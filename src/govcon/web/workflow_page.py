"""Authenticated, read-only workflow explorer. Animation never executes work."""
from datetime import UTC, datetime
import os
from urllib.parse import urlsplit, urlunsplit

from fastapi import Request
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import func, select

from govcon.ai.providers import resolve_provider_model
from govcon.ai.routing import describe_route
from govcon.config import get_settings
from govcon.db import session_scope
from govcon.display_time import format_pt
from govcon.models import AIProviderCall, BidDecision, BotApproval, DecisionRun, FilePage, Opportunity, Proposal, StoredFile, Task
from govcon.operating.guide import guided_walk
from govcon.operating.integrations import integration_cards
from govcon.ops.health import collect_health
from govcon.web.routes.common import _NeedsLogin, _render, _require_login


def workflow_page(request: Request):
    try:
        user = _require_login(request)
    except _NeedsLogin:
        return RedirectResponse('/login', status_code=303)
    return _render(request, 'workflow.html', {'active_page': 'workflow'}, user)


def workflow_snapshot(request: Request):
    try:
        _require_login(request)
    except _NeedsLogin:
        return JSONResponse({'error': 'Sign in to view workflow activity.'}, status_code=401)
    raw = request.query_params.get('opp', '')
    if raw and (not raw.isdigit() or len(raw) > 18):
        return JSONResponse({'error': 'Choose a valid opportunity.'}, status_code=400)
    settings = get_settings()
    with session_scope() as db:
        guide = guided_walk(db, int(raw) if raw else None)
        selected = guide['opportunity']
        opp_id = selected['id'] if selected else None
        route = describe_route(db, settings)
        cards = integration_cards(db, settings)
        by_name = {card['name']: card for card in cards}
        counts = dict(db.execute(select(Task.status, func.count()).group_by(Task.status)).all())
        calls_query = select(AIProviderCall).order_by(AIProviderCall.created_at.desc(), AIProviderCall.id.desc())
        if opp_id is not None:
            calls_query = calls_query.where(AIProviderCall.opportunity_id == opp_id)
        calls = [{
            'provider': row.provider, 'model': row.model or 'Not reported',
            'purpose': row.purpose, 'status': row.status,
            'when': format_pt(row.created_at, seconds=True),
            'latency': row.latency_ms, 'input_tokens': row.input_tokens,
            'output_tokens': row.output_tokens,
            'cost': str(row.cost_usd) if row.cost_usd is not None else None,
        } for row in db.scalars(calls_query.limit(12))]
        decision = db.scalar(select(BidDecision).where(BidDecision.opportunity_id == opp_id)
                             .order_by(BidDecision.created_at.desc(), BidDecision.id.desc()).limit(1)) if opp_id else None
        runs = [{
            'bundle': row.bundle_name, 'provider': row.provider, 'model': row.model,
            'confidence': str(row.confidence) if row.confidence is not None else None,
            'when': format_pt(row.created_at, seconds=True),
        } for row in db.scalars(select(DecisionRun).where(DecisionRun.opportunity_id == opp_id)
                               .order_by(DecisionRun.created_at.desc()).limit(5))] if opp_id else []
        package_task = db.scalar(select(Task).where(Task.opportunity_id == opp_id, Task.task_type == 'proposal_generation')
                                 .order_by(Task.created_at.desc(), Task.id.desc()).limit(1)) if opp_id else None
        proposal = db.scalar(select(Proposal).where(Proposal.opportunity_id == opp_id).limit(1)) if opp_id else None
        package = {'status': 'not queued', 'detail': 'No proposal-generation task or proposal is stored for this opportunity.', 'tag': 'info'}
        if package_task:
            package = {'status': package_task.status.replace('_', ' '),
                       'detail': f'Task {package_task.id}. Current step: {package_task.current_step or "not recorded"}. Attempts: {package_task.attempts}.',
                       'tag': 'bad' if package_task.status == 'failed' else 'info'}
        if proposal:
            package['detail'] += f' Proposal {proposal.id}: {proposal.status}.'
            if not package_task:
                package['status'] = proposal.status.replace('_', ' ')
        opportunity = db.get(Opportunity, opp_id) if opp_id else None
        files = []
        for row in db.scalars(select(StoredFile).where(StoredFile.opportunity_id == opp_id, StoredFile.active.is_(True)).order_by(StoredFile.id).limit(10)) if opp_id else []:
            methods = dict(db.execute(select(FilePage.text_source, func.count()).where(FilePage.file_id == row.id).group_by(FilePage.text_source)).all())
            files.append({'name': row.filename or 'Unnamed document', 'url': _public_url(row.url),
                          'status': row.extraction_status or 'not extracted', 'pages': row.page_count,
                          'characters': len(row.extracted_text or ''), 'methods': methods,
                          'excerpt': (row.extracted_text or '')[:650] if row.classification == 'PUBLIC' else None})
        call_totals = dict(db.execute(select(AIProviderCall.status, func.count()).where(AIProviderCall.opportunity_id == opp_id).group_by(AIProviderCall.status)).all()) if opp_id else {}
        source_url = _public_url((opportunity.links or {}).get('index') or (opportunity.links or {}).get('ui')) if opportunity else None
        facts = {
            'source': opportunity.source if opportunity else None,
            'solicitation': opportunity.solicitation_number if opportunity else None,
            'source_url': source_url,
            'posted': str(opportunity.posted_date) if opportunity and opportunity.posted_date else None,
            'files': files, 'call_totals': call_totals,
            'credentials': [
                {'name': name, 'configured': bool(value), 'location': 'Process environment' if os.environ.get(name) else ('.local/.env' if value else 'Not set in this process')}
                for name, value in [('SAM_API_KEY', settings.sam_api_key), ('DEEPSEEK_API_KEY', settings.deepseek_api_key), ('JEV_API_KEY', settings.jev_api_key), ('ANTHROPIC_API_KEY', settings.anthropic_api_key)]
            ],
            'missing': (decision.missing_information or {}).get('items', []) if decision else [],
            'coverage': (decision.rules_result or {}).get('scorecard', {}).get('coverage') if decision else None,
            'fallback': (decision.rules_result or {}).get('fallback', {}) if decision else {},
        }
        compliance_provider = settings.compliance_pass_b_provider or settings.ai_primary_provider
        models = []
        for name, provider, model, role in [
            ('Analysis', route['analysis_provider'], route['analysis_model'], 'Solicitation summaries and structured analysis'),
            ('Decision', route['decision_provider'], 'Structured decision service', 'Bid / no-bid recommendation; local rules are the fallback'),
            ('Price research', 'anthropic', resolve_provider_model(settings, provider_name='anthropic', model=settings.market_price_model)[1], 'Commercial web prices for pursued products'),
            ('Embeddings', 'local', settings.embedding_model, 'Semantic similarity, separate from bid approval'),
            ('Compliance pass B', compliance_provider, resolve_provider_model(settings, provider_name=compliance_provider, model=settings.compliance_pass_b_model)[1], 'Independent extraction / validation pass in the deeper compliance pipeline'),
            ('Decision fallback', route['decision_fallback'], 'Deterministic hard rules' if route['decision_fallback'] == 'rules' else 'Configured fallback', 'Used when the primary decision provider cannot run'),
        ]:
            card_name = {'deepseek': 'DeepSeek', 'anthropic': 'Anthropic', 'openai': 'OpenAI', 'jev': 'JEV', 'local': 'Local embeddings'}.get(provider, provider)
            card = by_name.get(card_name, {})
            if name == 'Price research':
                card = by_name.get('Claude web search', card)
            models.append({'name': name, 'provider': provider, 'model': model, 'role': role,
                           'status': 'Local rules' if provider == 'rules' else card.get('status', 'Not verified')})
        payload = {
            'updated': datetime.now(UTC).isoformat(), 'guide': guide,
            'health': [row for row in collect_health(db, settings)['checks'] if row['name'] in {'database', 'web', 'worker', 'scheduler'}],
            'counts': {'opportunities': db.scalar(select(func.count()).select_from(Opportunity)) or 0,
                       'running': int(counts.get('running', 0)),
                       'queued': int(counts.get('queued', 0)) + int(counts.get('retrying', 0)),
                       'pending': db.scalar(select(func.count()).select_from(BotApproval).where(BotApproval.status == 'pending')) or 0},
            'sources': [by_name[name] for name in ('SAM.gov', 'DIBBS', 'USAspending') if name in by_name],
            'models': models, 'routing': {key: route[key] for key in ('analysis_provider', 'analysis_model', 'decision_provider', 'decision_fallback', 'fallback_reason', 'source', 'version')},
            'calls': calls, 'decision_runs': runs, 'package': package, 'facts': facts,
            'decision': {'recommendation': decision.recommendation, 'score': str(decision.recommendation_score) if decision.recommendation_score is not None else None,
                         'human': decision.human_decision, 'when': format_pt(decision.created_at)} if decision else None,
            'policy': {'proprietary': settings.ai_external_allowed_for_proprietary,
                       'fci': settings.ai_external_allowed_for_fci, 'cui': settings.ai_external_allowed_for_cui},
        }
    return JSONResponse(payload, headers={'Cache-Control': 'no-store'})


def _public_url(value):
    """Show public source location without query credentials or URL userinfo."""
    if not value:
        return None
    parsed = urlsplit(str(value))
    if parsed.scheme not in {'https', 'http'} or not parsed.hostname:
        return None
    return urlunsplit((parsed.scheme, parsed.hostname, parsed.path, '', ''))
