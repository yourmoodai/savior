# Which words may Savior change?

A toxicity score can identify a word that conveys disapproval while telling
us little about what happens to the instruction if we remove it. “Refresh
the stale cache” is a case in point. A classifier must distinguish profanity
from criticism. A contextual rewriter must distinguish an aside from the
work requested. [ADR 16](../adr/0016-local-emotional-privacy.md) defines the
required result. Model selection is open.

## Three ways to process the same draft

| Design | Data flow | What the experiment can resolve |
| --- | --- | --- |
| Current MUDES baseline | A BERT encoder and token head score overlapping windows. Rust expands selected spans to words, merges adjacent selections, and replaces each merged span. | Establishes the cost and selection errors of the current delivery path. The mixed cache example removes a task adjective and retains the aside. |
| Separate models | A word classifier and a contextual edit model each read the immutable source. Both map their proposals back to the original UTF-8 bytes. | The stages can specialize and be evaluated independently. Loading two artifacts and reading the input twice can consume the latency saved by running them concurrently. Measure sequential and concurrent scheduling on the same hardware. |
| Shared encoder | Encode each window once. A word head proposes masks. A constrained decoder uses the same hidden states and source offsets to propose contextual edits. | Sharing removes a second encoding pass. Competing training objectives may hurt word selection or meaning preservation. A decoder generating replacement tokens sequentially still adds time after encoding. Measure it on drafts that actually require an edit. |

In both candidates, a proposal identifies its submission, source range, and
edit kind. Only a contextual proposal supplies replacement text. Rust supplies
the exact profanity mask, checks proposals together, and copies the untouched
source. If a contextual range includes a profane word and the proposals imply
different outputs, refuse. Matching proposals from overlapping model windows
for the same word produce one mask. Adjacent distinct profane words receive
one mask each, preserving the separator. The adapter consumes the existing
success or refusal result. Prompts, tokenizer offsets and hidden states live
only for the active submission in the inference path.

## Workshop precedents

Workshop's harness binds an event to a run and its policy before allowing
a state change. Gyst applies that separation to proposed filenames and the
filesystem operation that would rename a file. For Savior, the analogous
point of authority is the Rust edit validator. Reuse the rule that a decision
belongs to one submission and that terminal work cannot resume. A second
human approval on each prompt would change Savior's submission contract.
[Harness binding check](https://github.com/yourmoodai/workshop/blob/219c68112d2ee0e359fa34bb11d874c728d83c52/capabilities/runtime/agent_harness/src/agent_harness.cpp#L99)
· [Gyst's side-effect separation](https://github.com/yourmoodai/workshop/blob/219c68112d2ee0e359fa34bb11d874c728d83c52/apps/yourmood/apple/gyst/docs/adr/0001-gyst-organizing-the-junk-drawer.md#decision)

Mercury's segmentation implementation loads separate encoder and decoder
sessions into a registry. The encoder returns features and scale factors.
The decoder needs those factors to map a point in the original image into
the encoder's coordinates. In Savior the analogous dependency is an offset
map from each model window back to the original draft, especially across
Unicode boundaries. Reuse initialized weights across requests and reuse
draft-derived features only within a request. Whether the text models
can share useful features is the hypothesis under test.
[Session registry](https://github.com/yourmoodai/workshop/blob/219c68112d2ee0e359fa34bb11d874c728d83c52/capabilities/cognition/segment/segment/src/models.rs#L25)
· [Encode and decode](https://github.com/yourmoodai/workshop/blob/219c68112d2ee0e359fa34bb11d874c728d83c52/capabilities/cognition/segment/segment/src/pipeline.rs#L60)

## Paired experiment

1. Freeze reviewed annotations and test partitions before tuning. Include
   “I am so frustrated with this. Refresh the stale cache” alongside a request
   to translate the same emotional statement. Add direct criticism, urgency,
   negation, adjacent profanity, quoted literals, multibyte text, and clauses
   crossing window boundaries. Mark the facts and instructions that must
   survive, permitted edits, and expected refusals. Review disagreement over
   ambiguous examples before treating them as reference labels.
2. Run all three designs over identical fixtures. For synthetic diagnostic
   runs retain each stage's proposals and the final decision. Attribute errors
   to selection, contextual rewriting, or validation. Measure exact-word
   precision and recall, meaning preservation, remaining incidental emotion,
   and refusal coverage separately. Count refusals on eligible valid fixtures
   as failures. For observed baseline examples, see the
   [December diagnostic and raw samples](../evaluation.md#stale-cache-diagnostic).
3. For each model configuration, identify artifacts, tokenizer, training and
   evaluation partitions, thresholds, precision, thread limits, and backend.
   Compare fresh and retained runtimes through the installed adapter. Time
   queueing, initialization, tokenization, each model stage, validation, and
   synchronous inspection work in separate profiling runs. Verify complete
   input coverage and that a controlled receiver sees exactly the validated
   bytes or nothing on refusal. Exercise cancellation followed by a new draft.
4. Evaluate against the [measurement contract](../adr/0016-local-emotional-privacy.md#quality-of-service).
   The 100 ms milestone uses the same input ceiling and adapter boundary as
   the strict 50 ms release gate. Keep a failing design in research. If both
   pass, compare reviewed errors and refusals on the paired holdout, then
   cold load, peak memory and latency headroom. Record the tradeoff and the
   winning artifact identities for a separate promotion decision under ADR 2.

## Reproduce the compact encoder screen

The offline lab trains three encoders from Google's two-layer, 128-wide
uncased BERT. The independent encoders train with one objective each. The
shared encoder trains on the mean of both head losses. Each run starts from
the same weights, seed, split and example order. The lowest validation loss
selects the checkpoint for each architecture. The fixture file contains
synthetic, provisional annotations partitioned by task family.
[Pinned upstream checkpoint and Apache-2.0 model card](https://huggingface.co/google/bert_uncased_L-2_H-128_A-2/tree/30b0a37ccaaa32f332884b96992754e246e48c5f)

From the repository root, explicitly fetch dependencies and weights. The
training command runs offline after setup. Choose a new directory for each
training run and a new filename for each screen. The baseline uses the
pinned MUDES artifacts from the development setup.

```sh
uv run --script scripts/train-prompt-editor.py fetch
uv run --offline --script scripts/train-prompt-editor.py train --output .cache/prompt-editor-v1
cargo build --release --locked -p savior --bin prompt_editor --features training
python3 scripts/screen-prompt-editors.py .cache/prompt-editor-v1 .cache/prompt-edit-screen.json
```

Use `--profile profiling` in place of `--release` for symbols, or omit
`--release` for debug execution. Exercise one boundary directly with
`target/profiling/prompt_editor shared .cache/prompt-editor-v1 ceiling`.
On macOS, prefix that command with `/usr/bin/time -l` for peak process RSS.
Run the edit contract regressions with `cargo test --locked -p savior editing::`.
Exercise the timing report and its exit status with
`python3 -m unittest discover -s scripts -p test_prompt_editor_screen.py`.
The screen records a percentile only when every requested timed attempt
succeeds. Holdout refusals are scored against their individual fixtures.

Rust verifies pinned tokenizer and config bytes, checks each trained artifact
against its local run manifest, and compares a Unicode probe's token offsets
and head logits against the PyTorch export. Each word head chooses keep or
mask. The contextual head chooses copy, remove, or capitalize. A maximum
class probability below 0.55, conflicting window decisions, or an unsafe
source edit refuses the attempt. This threshold is a fixed experiment setting.
The installed release trust chain and adapter remain separate qualification
requirements.

The screen records source-relative proposals, exact output or refusal, and
timings on identical held-out inputs. Word counts use exact proposed ranges.
For the baseline, the available ranges are already merged and subject to
protected-range refusal. A refused baseline can therefore supply no candidate
words. On forwarded valid tasks the screen also counts edits outside the
annotated ranges and cases with surviving bytes from the annotated aside.
Both measures diagnose errors against provisional labels. Semantic review,
including the review of unexpected additions, remains necessary.

### December 8 candidate results

On an Apple M5 the shared encoder reproduced the independent models' final
decisions on all twelve held-out fixtures. Each matched eight provisional
expectations, including one expected refusal. MUDES in omission mode matched
two. Exact-output scoring includes both word selection and the required
mask text. Omission and masking necessarily differ on profane words.
[Synthetic results, proposals, raw durations and artifact hashes](../evidence/2026-12-08-prompt-editor-comparison.json)

| Rust lab configuration | Short, fresh process range (5 runs) | 511 tokens, resident max (3 runs) | 20,000 tokens, resident (1 run) |
| --- | ---: | ---: | ---: |
| MUDES, omit | 254–273 ms | 670 ms | 19,694 ms |
| Separate encoders, sequential | 23.7–24.7 ms | 20.1 ms | 751 ms |
| Separate encoders, concurrent | 23.3–23.8 ms | 14.4 ms | 463 ms |
| Shared encoder | 15.4–16.0 ms | 11.7 ms | 387 ms |

Short timings include fresh process startup and exit with uncontrolled OS
caches. Longer fixtures repeat the single-token word `a`. All four paths
returned those longer inputs unchanged. The shared path covers the longest
fixture with 53 overlapping windows. Even with resident weights, its single
ceiling observation exceeded the 100 ms milestone. These lab samples cannot
qualify installed-client p99.

Both compact designs selected four of five annotated profane words with zero
additional masks. They preserved `stale`, retained the recurrence in “this
failed again,” and produced one mask per word in adjacent profanity. Both
left “with this.” after removing the beginning of an aside and missed the
required capitalization of “This failed again.” They refused a translation
request whose emotional language was quoted, yet passed a protected
code literal containing profanity unchanged where the fixture expected refusal.
Every comparison uses the same frozen, provisional fixture labels. Task-byte
preservation alone missed both contextual editing errors.

The PyTorch and Rust candidate runtimes agreed on the Unicode probe's offsets
with maximum absolute logit error below 0.000003 for all heads. A separate
check of the pinned PyTorch MUDES checkpoint on the audit's standalone
`stale`, stale-cache, misleading-documentation and mixed-frustration cases
reproduced the selected scores within 0.000001. The observed false positives
are present in the reference runtime as well.

**Decision:** retain both candidates in the lab. The shared encoder merits
further long-input profiling, while neither schedule resolves the contextual
selection errors. The next quality experiment needs reviewed clause and
quotation labels with a fresh holdout. The next performance experiment must
reduce the cost of covering the complete draft. Reusing a warm process alone
cannot recover the observed ceiling overrun. Installed-client and release
qualification remain pending.

## Sources and their use

Page numbers below refer to the printed work or the numbered manuscript
page. Each entry identifies the observation borrowed and its application here.

| Source and locator | Application to the design |
| --- | --- |
| Marco Tranquillin, Valliappa Lakshmanan and Firat Tekiner, *Architecting Data and Machine Learning Platforms*, first edition, ch. 11, “Training-Serving Skew” and “Continuous Evaluation and Training” | Configuration and preprocessing can diverge between evaluation and deployment. Bind the tokenizer, model weights and transformation policy used in testing to the installed artifacts admitted by ADR 2. |
| Chip Huyen, *AI Engineering*, first edition, ch. 9, pp. 433–434 | Autoregressive decoding depends on earlier tokens even when prior computations are cached. Profile the candidate's replacement length and decoder time separately from source encoding. |
| Flemming Nielson, Hanne Riis Nielson and Chris Hankin, *Principles of Program Analysis*, ISBN 3-540-65410-0, ch. 4, p. 234 | A sound approximation is relative to a defined property. State precisely what offset and byte-copy validation ensures. Decide whether the selected word carried an instruction using reviewed examples. |
| Jan Beirlant, Yuri Goegebeur, Johan Segers and Jozef Teugels, *Statistics of Extremes*, Wiley, 2004, §3.2 and p. 205 | The few observations near a sample maximum carry substantial uncertainty. Report sample ranks and cohort sizes. The book's discussion of how many extremes to include in a fitted tail motivates caution about extrapolation. ADR 16 specifies a directly observed percentile. |
| Hala Nelson, *Essential Math for AI*, first edition, “Performance Measures for Classification Models,” pp. 109–110 | False positives and false negatives carry different costs. Count harmless words selected and profane words missed. Raising a global threshold can trade one error for the other while leaving contextual rewriting unresolved. |
| Jim Hall, *Technical Writing for Developers*, Apress, 2025, ch. 6, p. 51 | Hall describes readers who need different amounts of explanation. Start the principal ADR with an example a demo user recognizes and put the detailed comparison here for implementers. |
| Hanjing Li et al., *Towards AI That Improves Itself*, p. 25, discussion of outcome and process signals and evaluation coverage | Capture the intermediate edit proposal on synthetic fixtures to locate the source of a wrong final result. Use reviewed failures to expand development coverage. |
| Yi Duan et al., *The Last AI Built by Humans*, arXiv:2609.11873v1, §3.5.2, pp. 29–30 | Updating a judge alongside the candidate creates circular evidence. Keep a frozen independent holdout and verifier when judging revisions. Use synthetic or licensed examples in offline experiments. |

Two other sources explored possible model families. The 2024 EPUB
*Recursive Self-Improvement through Hybrid Connection of JEPA and Liquid
Neural Networks* (Sung Hun Kwag), ch. 5, proposes combining predictive representations and
adaptive dynamics. Momiao Xiong's *Mathematical Foundations of Artificial
Intelligence: Basics of Manifold Theory*, first edition, §5.3.2.1.1, p. 231,
derives properties of geodesics. Neither supplies a test connecting its
mechanism to a permitted text edit or a measured local latency advantage.
Revisit these ideas if a candidate makes such a prediction testable.
