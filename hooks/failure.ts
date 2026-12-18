const reasons: Record<string, string> = {
  protected_span_detected: 'savior could not safely edit protected text',
  model_unavailable: 'the local model is unavailable',
  model_not_configured: 'the local model has not been configured',
  model_incompatible: 'the local model is incompatible with this runtime',
  policy_unavailable: 'the local filtering policy is unavailable',
  busy: 'the local filter is busy',
  processing_timeout: 'local filtering timed out',
  inference_failed: 'the local model could not process this prompt',
  invalid_response: 'the local filter returned an invalid response',
  invalid_span: 'the local filter proposed an invalid edit',
  invalid_options: 'the local filter configuration is invalid',
  invalid_input: 'the prompt is not valid for local filtering',
  invalid_request: 'the local filtering request was invalid',
};

export function failure_reason(code: string) {
  return Object.hasOwn(reasons, code) ? reasons[code]! : 'local filtering failed unexpectedly';
}

export function failure_recovery(code: string): 'send_once' | 'edit' {
  return ['invalid_input', 'invalid_request'].includes(code) ? 'edit' : 'send_once';
}
