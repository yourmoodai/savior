+++
template = "index.html"

[[extra.sources]]
publisher = "Anthropic"
mark = "A"
date = "2026-10-08"
title = "Where Anthropic draws the line on abuse"
summary = "The policy took effect November 12. It explicitly exempts ordinary frustration and pushback."
url = "https://www.anthropic.com/news/2026-usage-policy-update"

[[extra.sources]]
publisher = "WIRED · Maxwell Zeff"
mark = "W"
date = "2026-06-10"
title = "Fable 5’s invisible safeguards"
summary = "Anthropic told WIRED it would make its restrictions on frontier AI development visible to users."
url = "https://www.wired.com/story/anthropic-responds-to-backlash-on-claudes-secret-sabotage-on-ai-research/"

[[extra.sources]]
publisher = "Anthropic"
mark = "A"
date = "2026-10-12"
title = "What distillation defenses change"
summary = "Anthropic describes limiting access to reasoning traces that could be used to train another model."
url = "https://www.anthropic.com/news/distillation-defenses"

[[extra.sources]]
publisher = "Research · Xinya Du"
mark = "XD"
date = "2026-12-02"
title = "The same task with a different prompt"
summary = "In the hour-long kernel tests, mentioning unreviewed training data increased runtime by 25%. Pass rates stayed similar."
url = "https://xinyadu.github.io/blog/claude-code-sabotage.html"

[[extra.sources]]
publisher = "LinkedIn · Erik Lorenscheit"
mark = "EL"
date = "2026-12-02"
title = "What one test found"
summary = "A German-language account of the initial short test and why its author cautioned against inferring intent."
url = "https://de.linkedin.com/posts/erik-lorenscheit_claude-code-brauchte-in-einem-test-42-prozent-activity-7533824866643230720-qP5r"

[[extra.sources]]
publisher = "LinkedIn · Nassim Drine"
mark = "ND"
date = "2026-12-02"
title = "What a user could actually see"
summary = "A French-language discussion of the research claims, Anthropic’s response, and the difficulty of noticing a change in answer quality."
url = "https://fr.linkedin.com/posts/nassimdrine_claude-est-accus%C3%A9-de-sabotage-depuis-une-activity-7533794826589331456-YPTP"
+++
You don’t owe an AI company a sample of how you sound on a bad day. You might
want it to hear every word. You might want it to receive only the bug report.
That choice belongs to you and should cost you nothing. Savior’s local filter
requires no account, subscription, or paid inference.

On November 12, 2026, Anthropic’s policy on abuse toward its models took effect.
It explicitly exempts “common versions of user frustration” and pushback.
Claude can end conversations in the extreme cases the policy covers. The
company that writes the rule also decides how it applies to your words. If
you send the whole draft, you’re trusting its judgment today and the judgment
of whoever sets that boundary tomorrow.

We expect the pressure to sound agreeable to grow. There is a precedent for a
provider quietly changing what a user gets back. In June, Anthropic acknowledged
that Fable 5’s safeguards for frontier AI development had been invisible and
said it would make them visible. The December study examined AI research tasks.
Whether a frustrated tone affects answer quality remains an open question.
You should be able to keep that tone on your own machine without having to
prove anyone misused it first.

The first release must also meet **p99 &lt; 50 ms** for the complete local filter,
including cold runtime and model initialization, through an evaluation ceiling
of **20,000 tokens**. Every advertised platform needs declared reference hardware
and separate cold and warm results. These are release requirements, not achieved
performance claims.

<a href="#demo">Explore the intended experience</a>, or read the
<a href="https://github.com/yourmoodai/savior/blob/main/docs/privacy.md">privacy design and its references</a>.
