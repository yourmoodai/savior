import io
import json
import unittest
from zipfile import ZipFile

from ergo_estimates import compare, digest, FOCUS, plan_digest


def archive(*, variant='matched', output_tokens=None, questions=None):
    binding = {'repository':'org/repo', 'pr':7, 'head':'head', 'base':'base', 'plans':{},
               'routing':{'routing':{'roles':dict.fromkeys(FOCUS, 'amazon_ergo')},
                          'models':{'amazon_ergo':{'model_id':'us.amazon.ergo-1.0', 'adapter':'converse',
                                                  'pricing':{'input_nanodollars':1100,'output_nanodollars':3300}}}}}
    if output_tokens is not None:
        binding['routing']['models']['amazon_ergo'].update(review_output_tokens=output_tokens)
    sizing = {'complete_evidence':True, 'first_pass_nanodollars':90000000}
    quote = {'binding':binding, 'review_sizing':dict.fromkeys(('baseline','adaptive'), sizing)}
    if questions is not None:
        quote['review_focus'] = questions
    out = io.BytesIO()
    with ZipFile(out, 'w') as z:
        for name in ('baseline', 'adaptive'):
            prompt = [{'role':'user', 'content':'Review the sum.\nReturn JSON with "rationale" in order.'}]
            primary = ['b' if name == 'adaptive' and variant == 'mismatch' else 'a']
            plan = {'primary_evidence':primary, 'chunks':[{'messages':prompt}]}
            manifest = {'chunks':[{'cached_assessment':variant == 'cached'}], 'review_plan':plan}
            binding['plans'][name] = plan_digest(manifest)
            if variant == 'tamper':
                prompt[0]['content'] += 'tampered'
            z.writestr(name+'-manifest.json', json.dumps({'commit_id':'head','manifest':manifest}))
        quote['id'] = digest(quote)
        z.writestr('quote.json', json.dumps(quote))
    return ZipFile(out)


class ErgoEstimates(unittest.TestCase):
    def test_replay_uses_frozen_questions_and_rejects_missing_roles(self):
        questions = {role: 'new '+role for role in FOCUS}
        requests = []
        def count(messages):
            requests.append(messages[-1]['content'])
            return 2
        with archive(questions=questions) as report:
            compare(report, count)
        self.assertIn('new correctness', requests[0])
        questions.pop('security')
        with archive(questions=questions) as report, self.assertRaisesRegex(ValueError, 'role questions'):
            compare(report, count)

    def test_frozen_ergo_allowance_sets_output_projection(self):
        with archive(output_tokens=8192) as report:
            arm = compare(report, lambda _: 10)['arms']['baseline']
        self.assertEqual(arm['first_pass_at_output_cap_nanodollars'], 33000 + 3*8192*3300)

    def test_same_evidence_and_three_initial_calls_per_chunk(self):
        requests = []
        def count(messages):
            requests.append(messages[-1]['content'])
            return 10
        with archive() as report:
            result = compare(report, count)
        self.assertEqual(result['primary_evidence_ids'], 1)
        self.assertEqual(len(requests), 6)
        self.assertEqual(requests[:3], requests[3:])
        for role, request in zip(FOCUS.values(), requests):
            self.assertIn(role+'\nReturn JSON', request)
        arm = result['arms']['adaptive']
        self.assertEqual(arm['input_only_nanodollars'], 33000)
        self.assertEqual(arm['first_pass_at_output_cap_nanodollars'], 33000+3*1024*3300)

    def test_rejects_confounded_or_mismatched_arms(self):
        for option, reason in [('cached','cached assessments'), ('mismatch','identical primary'), ('tamper','frozen quote')]:
            with self.subTest(option=option), archive(variant=option) as report, self.assertRaisesRegex(ValueError, reason):
                compare(report, lambda _:1)
