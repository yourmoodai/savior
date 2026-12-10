import json
import os
import subprocess
import time
import tempfile
import unittest
from unittest.mock import patch
import bedrock_client as client


class BedrockClientTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        env = patch.dict(os.environ, BEDROCK_REVIEW_ENABLED='true', AWS_REGION='us-east-1',
                         GITHUB_ACTIONS='false', REVIEW_COST_POLICY='false',
                         REVIEW_BUDGET_GRANT='test', GITHUB_TOKEN='private canary', REVIEW_BUDGET_LEDGER=temp.name+'/ledger.db')
        from budget import Ledger
        Ledger(temp.name+'/ledger.db').authorize({'id':'test', 'cap_nanodollars':10_000_000_000})
        env.start()
        self.addCleanup(env.stop)

    def test_ci_cannot_use_legacy_grants_without_repository_policy(self):
        with patch.dict(os.environ, GITHUB_ACTIONS='true'), patch('bedrock_client.invoke') as provider:
            with self.assertRaisesRegex(client.BedrockError, 'repository cost policy required'):
                client.complete([],time.monotonic()+10)
            provider.assert_not_called()

    def invoke(self, text='{}', stop='end_turn', code=0):
        output = json.dumps({'usage': {'inputTokens':20, 'outputTokens':20}, 'stopReason': stop, 'output': {'message': {'content': [{'text': text}]}}})
        def respond(argv, **kwargs):
            from pathlib import Path
            self.request = json.loads(Path(argv[argv.index('--cli-input-json')+1].removeprefix('file://')).read_text())
            return subprocess.CompletedProcess([], code, output, 'private canary')
        with patch('bedrock_client.subprocess.run', side_effect=respond) as run:
            value = client.complete([{'role': 'system', 'content': 'rules'}, {'role': 'user', 'content': 'synthetic diff'}], time.monotonic()+10)
            self.assertEqual(run.call_count, 1)
            self.assertIn('converse', run.call_args.args[0])
            return value, run.call_args

    def test_bounded_tool_free_request(self):
        value, call = self.invoke('```json\n{"findings":[]}\n```')
        self.assertEqual(value, {'findings': []})
        request = self.request
        self.assertEqual(request['system'], [{'text': 'rules'}])
        self.assertEqual(request['inferenceConfig'], {'maxTokens': 8192})
        self.assertNotIn('toolConfig', request)
        self.assertNotIn('GITHUB_TOKEN', call.kwargs['env'])
        self.assertEqual(call.kwargs['env']['AWS_MAX_ATTEMPTS'], '1')
        self.assertLessEqual(call.kwargs['timeout'], 10)

    def test_truncated_or_blocked_results_never_approve(self):
        for reason in ['max_tokens', 'tool_use', 'content_filtered', None]:
            with self.assertRaisesRegex(client.BedrockError, 'incomplete'):
                self.invoke('{}', stop=reason)

    def test_invalid_outputs_and_provider_errors_are_sanitized(self):
        for text in ['[]', '{', 'private canary', 'x'*client.MAX_RESPONSE_BYTES]:
            with self.assertRaises(client.BedrockError) as error:
                self.invoke(text)
            self.assertNotIn('canary', str(error.exception))
        with self.assertRaisesRegex(client.BedrockError, 'invocation failed'):
            self.invoke(code=1)

    def test_ergo_quote_matches_the_ledger_reservation(self):
        from budget import Ledger
        from model_catalog import input_capacity, selected
        from quote import estimate
        messages = [{'role': 'user', 'content': 'synthetic diff'}]
        inputs = client.count_tokens(messages)
        quoted = estimate({'chunks': [{'input_tokens': inputs, 'verification_input_units': inputs}]})
        first = next(item for item in quoted if item['phase'] == 'correctness')
        with patch.object(client, 'invoke', side_effect=client.BedrockError('offline')):
            with self.assertRaises(client.BedrockError):
                client.complete(messages, time.monotonic()+10)
        call, = Ledger(os.environ['REVIEW_BUDGET_LEDGER']).summary()['calls']
        self.assertEqual(first['estimated_nanodollars'], round(call['reserved_usd'] * 1e9))
        self.assertEqual(first['reserved_nanodollars'], first['calls'] * first['estimated_nanodollars'])
        self.assertEqual(input_capacity(), selected()['context_tokens'] - 16384)

    def test_reasoning_blocks_are_separate_from_the_final_answer(self):
        answer = {'text': '{"ok": true}'}
        reasoning = {'reasoningContent': {'reasoningText': {'text': 'synthetic'}}}
        for blocks, accepted in [([reasoning, answer], True), ([reasoning], False),
                                 ([answer, {'toolUse': {}}], False)]:
            envelope = {'usage': {'inputTokens': 12, 'outputTokens': 18}, 'stopReason': 'end_turn',
                        'output': {'message': {'content': blocks}}}
            with self.subTest(blocks=blocks), patch.object(client, 'invoke', return_value=envelope):
                if accepted:
                    self.assertEqual(client.complete([], time.monotonic()+10), {'ok': True})
                else:
                    with self.assertRaises(client.BedrockError):
                        client.complete([], time.monotonic()+10)

    def test_validation_stops_qualification_and_redacts_provider_text(self):
        from qualify import qualify
        from pathlib import Path
        message = ("An error occurred (ValidationException) when calling the Converse operation: "
                   "This model doesn't support the temperature field. Remove temperature and try again. Private details")
        error = subprocess.CompletedProcess([], 255, '', message)
        directory = Path(os.environ['REVIEW_BUDGET_LEDGER']).parent
        from unittest.mock import Mock
        process = client.subprocess.run
        aws = Mock(return_value=error)
        def dispatch(command, *args, **kwargs):
            return (aws if command[0] == 'aws' else process)(command, *args, **kwargs)
        with patch.object(client.subprocess, 'run', side_effect=dispatch):
            report = qualify(directory/'qualification.json')
        aws.assert_called_once()
        self.assertFalse(report['qualified'])
        self.assertEqual(report['invalid_request'], {'field': 'temperature'})
        self.assertNotIn('Private details', json.dumps(report))

    def test_converse_retries_transient_errors_with_separate_reservations(self):
        from budget import Ledger
        failure = subprocess.CompletedProcess([], 255, '', 'An error occurred (ThrottlingException) when calling the Converse operation')
        output = {'usage': {'inputTokens': 12, 'outputTokens': 18}, 'stopReason': 'end_turn',
                  'output': {'message': {'content': [{'text': '{}'}]}}}
        success = subprocess.CompletedProcess([], 0, json.dumps(output), '')
        with patch.object(client.subprocess, 'run', side_effect=[failure, success]), patch.object(client.time, 'sleep'):
            self.assertEqual(client.complete([], time.monotonic()+10), {})
        calls = Ledger(os.environ['REVIEW_BUDGET_LEDGER']).summary()['calls']
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[1]['metrics']['usage']['outputTokens'], 18)

    def test_configuration_and_deadline_fail_before_request(self):
        for changes in [{'BEDROCK_REVIEW_ENABLED': ''}, {'AWS_REGION': ''}, {'REVIEW_BUDGET_GRANT': ''}]:
            with patch.dict(os.environ, changes), patch('bedrock_client.subprocess.run') as run:
                with self.assertRaises(client.BedrockError):
                    client.complete([], time.monotonic()+10)
                run.assert_not_called()
        with patch('bedrock_client.subprocess.run') as run:
            with self.assertRaises(client.BedrockError):
                client.complete([], time.monotonic()-1)
            run.assert_not_called()

    def test_timeout_does_not_expose_evidence(self):
        with patch('bedrock_client.subprocess.run', side_effect=subprocess.TimeoutExpired('private canary', 1)):
            with self.assertRaisesRegex(client.BedrockError, 'deadline'):
                client.complete([], time.monotonic()+10)

    def test_oversized_request_never_launches(self):
        with patch('bedrock_client.subprocess.run') as run:
            with self.assertRaisesRegex(client.BedrockError, 'request exceeds'):
                client.complete([{'role': 'user', 'content': 'x'*client.MAX_REQUEST_BYTES}], time.monotonic()+10)
            run.assert_not_called()

    def test_packing_estimate_is_local_and_counts_utf8_bytes(self):
        with patch('bedrock_client.subprocess.run') as run:
            self.assertEqual(client.count_tokens([{'role':'user','content':'é'}]), 1154)
            run.assert_not_called()

    def test_timeout_retains_prompt_bounded_reservation(self):
        from budget import Ledger
        from model_catalog import cost, reserved_input_tokens, selected
        messages = [{'role':'user','content':'diff'}]
        with patch('bedrock_client.subprocess.run', side_effect=subprocess.TimeoutExpired('aws', 1)):
            with self.assertRaises(client.BedrockError):
                client.complete(messages, time.monotonic()+10)
        summary = Ledger(os.environ['REVIEW_BUDGET_LEDGER']).summary()
        model = selected()
        expected_inputs = reserved_input_tokens(model, client.count_tokens(messages))
        self.assertEqual(summary['committed_usd'], cost(model, expected_inputs, 8192)/1e9)
        self.assertLess(summary['committed_usd'], cost(model, model['context_tokens'], 8192)/1e9)

    def test_only_explicit_truncation_gets_one_larger_retry(self):
        def envelope(stop):
            return {'usage': {'inputTokens': 20, 'outputTokens': 20}, 'stopReason': stop,
                    'output': {'message': {'content': [{'text': '{}'}]}}}
        with patch('bedrock_client.invoke', side_effect=[envelope('max_tokens'), envelope('end_turn')]) as invoke:
            self.assertEqual(client.complete([], time.monotonic()+10), {})
            self.assertEqual([c.args[1]['inferenceConfig']['maxTokens'] for c in invoke.call_args_list], [8192,16384])
        with patch('bedrock_client.invoke', return_value=envelope('max_tokens')) as invoke:
            with self.assertRaises(client.BedrockError):
                client.complete([], time.monotonic()+10)
            self.assertEqual(invoke.call_count, 2)
