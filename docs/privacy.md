# Emotional privacy

Savior helps you choose how much personal emotional expression accompanies a
task sent to an AI service. The first-release contract masks individual profane
words and neutralizes nonessential emotional commentary on your computer.
It preserves the task rather than inventing a friendlier version of it.

## What leaves your computer

On a supported submission, the intended path is:

```text
your draft → local detection → validated edits → resulting submission → AI service
```

The AI service receives the resulting text and its normal connection and account
information. Savior must withhold a submission when it cannot validate the edits.
The diagram describes the submission path; the host can have other outbound paths.

An explicit plugin action, `send original once`, is implemented with activation
gated on installed-host qualification. Where qualified, it sends the displayed
blocked prompt unchanged and skips emotional privacy filtering for that single
submission. Repeated attempts never authorize it. Gateway overrides remain
unavailable. [Decision and qualification](adr/0024-authorize-one-unfiltered-submission.md).

Privacy begins with reducing what is disclosed. Wanting less personal material
available for training, retention, profiling, or marketing is a reason to use
local controls. It is not evidence about a particular provider's practices.
Savior cannot control downstream use of content that you do submit.

## The editing contract

Replace each detected profane word with the consistent literal `@#$%!`.
Do not replace a surrounding sentence simply because it contains profanity.
Neutralize emotional commentary only where its removal or local replacement
preserves the task's meaning. Preserve source text outside validated edit spans.

| Synthetic input | Required result |
| --- | --- |
| `Fix this fucking timeout. Keep the test.` | `Fix this @#$%! timeout. Keep the test.` |
| `I'm furious this failed again. Fix the timeout.` | `This failed again. Fix the timeout.` |
| `This implementation is incorrect. Fix it urgently.` | Unchanged: criticism and urgency are task information. |
| `Write a furious character's dialogue.` | Unchanged: emotion is part of the requested content. |

These are acceptance examples, not measured detector results. Implementation
must establish individual word boundaries and context before editing. A broad
offensiveness span is insufficient evidence to replace all words inside it.
Protect code, quotations, paths, URLs, technical literals, and task content.
Block ambiguous cases and let the user resolve them. Do not guess at facts,
intent, or a person's psychological state.

## Anonymity and inference

Anonymity is a design goal whose coverage must be stated separately from
emotional privacy. This release does not hide accounts, IP addresses, identities,
or all emotional signals. Names and identifying details in unmatched text remain.
Symbols can reveal that a word was masked, and a neutral sentence can still
reveal frustration through context. No current measurement establishes resistance
to emotional inference, profiling, authorship attribution, or re-identification.

Do not describe profanity detection as mood detection. An edit says what text
was selected under a processing rule; it does not establish that the author is
angry, abusive, distressed, or a member of a cultural group.

## Cultural context

Users choose what to disclose; Savior does not prescribe a culturally correct
way to address software. Profanity, emphasis, quotation, reclaimed language,
humor, and direct criticism require contextual evaluation. Do not infer a user's
culture from their wording or apply nationality-based personality assumptions.

Qualification must include reviewed examples of quoted and task-relevant emotion,
direct criticism, urgency, idioms, dialect variation, and mixed-language input.
Report false edits and missed disclosures separately for the contexts actually
tested. An English social-media detector does not establish multilingual support
or fairness across communication styles.

## Local copies and consent

Savior's inference stays offline after setup. Original prompts must not enter
logs or training data. Full-text traces are disabled by default and require
separate, explicit consent. Metrics consent does not authorize text retention.
Live viewing displays originals locally and can expose them to terminal capture.
[Inspection](inspection.md) owns retention, export, and deletion details.

The current host boundary covers supported Claude Code prompt-box submissions.
It does not establish control over slash commands, other origins, host telemetry,
voice uploads, other plugins, or material already shared. Stronger egress control
requires its own design and independent observation.

## Evidence required

Release qualification must assess exact word masking and emotional neutralization
separately. Reviewed cases must establish fact, instruction, urgency, criticism,
and task-emotion preservation, unsupported additions, residual disclosure, and
ambiguous-case refusal. Model agreement cannot substitute for reviewed judgments.

Tests must observe the installed client and a controlled receiver on each
advertised platform. Local text checks do not prove delivery or the absence of
other outbound routes. Claims about reduced emotional inference require a
separate evaluation with defined observers, baselines, and limitations.
[Release readiness](release-readiness.md) records implementation gaps;
[evaluation](evaluation.md) owns measured outcomes.

## Design references

Bowman, Gesher, Grant, and Slate, *The Architecture of Privacy*, chapter 2,
“Implementation Considerations,” pp. 27–28, motivates minimizing collection and
protecting intermediate copies. Chapter 11's secure-messaging use case,
pp. 134–137, separates content disclosure from identification through metadata.
Savior applies these ideas to local submission editing; the book does not
establish that this implementation provides anonymity.

Blanchard, Mizoguchi, and Lajoie, “Structuring the Cultural Domain with an Upper
Ontology of Culture,” in *Handbook of Research on Culturally-Aware Information
Technology: Perspectives and Models*, chapter 9, pp. 183–185 and 196–198,
discusses limits of group-level cultural models and distinctions among affective
concepts. Savior's requirements for contextual review and avoiding personal
classification are design applications, not validated outcomes from that research.

## Optional filters

An [experimental native detector](filters.md) sees the complete draft. The offline behavior of the built-in filter cannot establish how another library handles data.
