# Fast intent model replies (Live chat 14, gordo-v1su4/creative-studio-pro#102)

Chat Completions replies from `gpt-5-nano` (`reasoning_effort: minimal`, strict `json_schema` "moves"), as the
`openai` SDK v7.65.0 returns them. Read by `tests/integration/live-intent.test.ts` through a fake client.

- `find-red-vial-real.json`: **captured live** on 2026-11-30 from one call (with the operator's OK): the TR130 copy on
  Cut, its latest cut (59 entries, Restraint slips at 47), the Blood Rush story brief, and the words "the part when he
  drinks the red blood rush vial in the bathroom". 5,339 tokens in (none cached), 140 out, $0.00032, **1.75 s**. It
  picked two party shots (PTY_0040, PTY_0050): TR130's shots carry only their titles and no take tags, so nothing in
  the list says "red vial" or "bathroom". The prompt was tightened after this call (codes only where a shot's own
  words fit; never open_shot after find_shot). An earlier call that day sent an empty ask by mistake: 2.5 s, 5,302
  tokens, no moves; it is not kept.
- `latest-cut.json`, `isolate-loop-mute.json`, `find-red-vial.json`, `trailer-ideas.json`: shaped by hand on the
  captured reply (same fields, model and token sizes), for the answers the ticket's three phrases should give and for
  an ask that is the Agent's.
