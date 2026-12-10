"""Bounded, tool-free Bedrock calls using short-lived AWS credentials."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

from budget import Ledger, BudgetError, BudgetExhausted
from diagnostics import record
from prompt_profiles import settings
from model_catalog import output_limit, selected, input_capacity, reserved_input_tokens, cost as model_cost

MAX_RESPONSE_BYTES = 1048576  # 1 MiB
MAX_REQUEST_BYTES = 524288  # 512 KiB


class BedrockError(Exception):
    """Content-free diagnostic safe to publish in a review report."""


class InvalidModelRequest(BedrockError):
    def __init__(self, field=None):
        self.field = field
        super().__init__('bedrock rejected the request' + (f': unsupported {field}' if field else ' (ValidationException)'))


class TransientConverseError(BedrockError):
    pass


def conversation(messages):
    return {'system': [{'text': m['content']} for m in messages if m['role'] == 'system'],
            'messages': [{'role': m['role'], 'content': [{'text': m['content']}]} for m in messages if m['role'] != 'system']}


def estimate_input_units(messages, deadline=None):
    """Estimate packing size without claiming an exact model token count."""
    # DeepSeek V3.2 has no CountTokens API. Spending reserves full context separately.
    return 1024 + sum(128 + len(m['content'].encode('utf-8')) for m in messages)


# Compatibility for stored research protocols; these units are not measured tokens.
count_tokens = estimate_input_units


def invoke(operation, payload, deadline):
    remaining = min(240, deadline - time.monotonic())
    if remaining <= 0:
        raise BedrockError('bedrock assessment deadline exhausted')
    region = 'us-east-1'
    request = json.dumps(payload)
    if len(request.encode()) > MAX_REQUEST_BYTES:
        raise BedrockError('bedrock request exceeds size limit')
    # A private temporary file keeps review evidence out of process arguments.
    env = {key: value for key, value in os.environ.items() if key.startswith('AWS_') or key in ('PATH', 'HOME')}
    env.update(AWS_MAX_ATTEMPTS='1', AWS_PAGER='')
    try:
        with tempfile.NamedTemporaryFile(mode='w+', suffix='.json') as payload:
            payload.write(request)
            payload.flush()
            result = subprocess.run(['aws', 'bedrock-runtime', operation, '--region', region,
                                     '--cli-input-json', 'file://'+payload.name, '--output', 'json',
                                     '--cli-connect-timeout', '10', '--cli-read-timeout', str(max(1, int(remaining)))],
                                    text=True, capture_output=True, env=env, timeout=remaining, check=False)
    except subprocess.TimeoutExpired:
        raise BedrockError('bedrock call exceeded its execution deadline') from None
    except OSError:
        raise BedrockError('aws cli unavailable') from None
    if result.returncode:
        code = re.search(r'An error occurred \(([A-Za-z]+)\) when calling the Converse operation', result.stderr or '')
        if code and code[1] == 'ValidationException':
            field = re.search(r"This model doesn't support the (temperature|topP|maxTokens|stopSequences) field\.", result.stderr)
            raise InvalidModelRequest(field[1] if field else None)
        if code and code[1] in {'ThrottlingException', 'ServiceUnavailableException', 'InternalServerException', 'ModelNotReadyException'}:
            raise TransientConverseError('bedrock converse failed: ' + code[1])
        if code and code[1] in {'AccessDeniedException', 'ResourceNotFoundException',
                                'ServiceQuotaExceededException', 'ModelErrorException'}:
            raise BedrockError('bedrock converse failed: ' + code[1])
        raise BedrockError('bedrock invocation failed; check role permissions, model access and quota')
    if len(result.stdout.encode()) > MAX_RESPONSE_BYTES:
        raise BedrockError('bedrock response exceeds size limit')
    try:
        value = json.loads(result.stdout)
        if not isinstance(value, dict):
            raise ValueError()
        return value
    except (ValueError, TypeError):
        raise BedrockError('bedrock returned invalid JSON') from None


def complete(messages, deadline, *, purpose='assessment', identity=None, expanded=False, transport_attempt=0, json_attempt=0):
    if os.environ.get('BEDROCK_REVIEW_ENABLED') != 'true':
        raise BedrockError('bedrock review disabled')
    try:
        model = selected()
    except (ValueError, KeyError):
        raise BedrockError('invalid model routing') from None
    if os.environ.get('AWS_REGION') != model['region']:
        raise BedrockError('bedrock region is not configured for this reviewer')
    policy = os.environ.get('REVIEW_COST_POLICY') == 'true'
    if os.environ.get('GITHUB_ACTIONS') == 'true' and not policy:
        raise BedrockError('repository cost policy required')
    if not policy and not os.environ.get('REVIEW_BUDGET_GRANT'):
        raise BedrockError('explicit spending approval required')
    if policy:
        from model_catalog import current_pricing
        try:
            current_pricing(model)
        except ValueError:
            raise BedrockError('unsupported_pricing') from None
    profile, temperature, before_call = settings.get()
    payload = {'modelId': model['model_id'], **conversation(messages),
               'inferenceConfig': {'maxTokens': output_limit(model, purpose, expanded=expanded), 'temperature': temperature}}
    if not model.get('temperature_supported', True):
        payload['inferenceConfig'].pop('temperature')
    if len(json.dumps(payload).encode()) > MAX_REQUEST_BYTES:
        raise BedrockError('bedrock request exceeds size limit')
    if deadline <= time.monotonic():
        raise BedrockError('bedrock assessment deadline exhausted')
    path = os.environ.get('REVIEW_BUDGET_LEDGER')
    if not path:
        raise BedrockError('persistent review budget ledger required')
    inputs = count_tokens(messages, deadline)
    if inputs > input_capacity():
        raise BedrockError('prompt exceeds token budget; subdivision required')
    reserved_inputs = reserved_input_tokens(model, inputs)
    ledger = Ledger(path)
    identity = identity or hashlib.sha256(json.dumps(messages, sort_keys=True).encode()).hexdigest()
    if before_call is not None:
        before_call(model_cost(model, reserved_inputs, payload['inferenceConfig']['maxTokens']))
    try:
        key = ledger.reserve(reserved_inputs, payload['inferenceConfig']['maxTokens'],
                             os.environ.get('REVIEW_BUDGET_PHASE', 'review'), purpose+':'+identity, model=model)
        started = time.monotonic()
        from chat_transport import invoke_chat, ChatError
        try:
            if model['adapter'] == 'converse':
                envelope = invoke('converse', payload, deadline)
            else:
                envelope = invoke_chat(model, messages, payload['inferenceConfig'], deadline)
        except (ChatError, TransientConverseError) as error:
            if isinstance(error, ChatError) and error.envelope is not None:
                ledger.reconcile(key, error.envelope, time.monotonic()-started)
            retryable = isinstance(error, TransientConverseError) or error.retryable
            if retryable and transport_attempt < 2 and deadline-time.monotonic() > 2**transport_attempt:
                time.sleep(2**transport_attempt)
                return complete(messages, deadline, purpose=purpose, identity=identity,
                                expanded=expanded, transport_attempt=transport_attempt+1, json_attempt=json_attempt)
            raise
        record(stage='transport', profile=profile, purpose=purpose, request_hash=identity,
               inference_config=payload['inferenceConfig'], response=envelope, seconds=time.monotonic()-started)
        ledger.reconcile(key, envelope, time.monotonic()-started)
        from result_cache import measure
        measure('call', input_tokens=envelope['usage']['inputTokens'], output_tokens=envelope['usage']['outputTokens'])
    except BudgetError as error:
        (Path(path).parent / 'budget-blocked.json').write_text(json.dumps({
            'reason': 'budget_exhausted' if isinstance(error, BudgetExhausted) else 'spending_unresolved',
            'required_nanodollars': model_cost(model, reserved_inputs, payload['inferenceConfig']['maxTokens'])}))
        raise BedrockError(str(error)) from None
    try:
        if envelope['usage']['inputTokens'] > input_capacity():
            raise BedrockError('actual input exceeds token budget; subdivision required')
        if envelope.get('stopReason') == 'max_tokens' and not expanded and purpose != 'overview' and (
                output_limit(model, expanded=True) > output_limit(model, purpose)):
            return complete(messages, deadline, purpose=purpose, identity=identity, expanded=True, transport_attempt=transport_attempt, json_attempt=json_attempt)
        if envelope.get('stopReason') == 'max_tokens':
            raise BedrockError('response incomplete: subdivision required')
        if envelope.get('stopReason') != 'end_turn':
            raise BedrockError('bedrock response incomplete or blocked')
        content = envelope['output']['message']['content']
        if model['adapter'] == 'converse':
            content = [block for block in content if set(block) != {'reasoningContent'}]
        if not content or any(set(block) != {'text'} for block in content):
            raise ValueError()
        raw = ''.join(block['text'] for block in content).strip()
        if model['adapter'] == 'chat_completions':
            from chat_transport import answer_text
            # Usage includes reasoning, even when answer extraction fails.
            raw = answer_text(raw, model.get('response_format', 'json'))
        fenced = re.fullmatch(r'```(?:json)?\s*\n(.*?)\n```', raw, re.DOTALL)
        value = json.loads(fenced.group(1) if fenced else raw)
        if not isinstance(value, dict):
            raise ValueError()
        return value
    except (ValueError, KeyError, TypeError, AttributeError):
        record(stage='invalid_answer', purpose=purpose, attempt=json_attempt)
        if json_attempt+1 < model.get('json_attempts', 1) and deadline > time.monotonic():
            retry = [*messages, {'role': 'system', 'content':
                'The previous response was invalid JSON. Assess the original evidence again. '
                'Return exactly one complete JSON object matching the requested fields. '
                'Finish reasoning before writing the final JSON; do not include unfinished hypotheses.'}]
            return complete(retry, deadline, purpose=purpose, expanded=expanded,
                            transport_attempt=transport_attempt, json_attempt=json_attempt+1)
        raise BedrockError('bedrock returned invalid JSON') from None
