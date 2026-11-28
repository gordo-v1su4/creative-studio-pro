---
status: accepted (2026-11-28)
---

# Renders are filed into the show's Higgsfield project, which the operator makes

Higgsfield keeps everything it renders, in one pool of every job ever run. Each take this app gets from Higgsfield is now also **filed**: attached by its job id to a folder in its show's **Higgsfield project**, so the operator can find a show's work on higgsfield.ai the way it is organised here. There is one project per show (Bloodrush for `BLR`). Inside it there is a folder per episode or trailer code (`TR130`, `EP101`), each holding `References` and `Shots`, and `Shots` holds a folder per scene code (`TR130/Shots/PAR`). Grids go in their scene's folder, and teasers and other montage takes in the episode folder. Filing copies nothing and costs no credits. This app never reads the folders back: Review Room stays the one place takes are stored and reviewed (ADR 0001), and the take's job id stays the link.

**The operator makes the project, and the app makes everything inside it.** A Higgsfield project is a Cinema Studio project, and it must always be private. The CLI, which is how this app reaches Higgsfield, can neither create a project as private nor set or read its privacy. Only the MCP can, and only a Claude chat has the MCP. The operator works through other agents too (Codex, the web app itself), and the app's own Agent runs on Kimi, so privacy can't depend on Claude. So the app does not create projects. In the show's settings it looks for the show's project among the operator's Higgsfield projects and asks whether it is the right one. If there is none, it says to make one in the web app, gives the exact name to use and says to set it private, then links it. Linking is the operator's one standing yes: from then on the app makes the folders it needs, as it needs them.

We chose this over three alternatives. Mirroring Review Room's series tree exactly (with scene folders and nothing else) would have had no place for references. Having the app create projects would have left each one at Higgsfield's default privacy until someone noticed. Filing from Claude's chats separately would have meant two ways of filing and renders filed twice.

## Consequences

- **Plain app code does the looking**, not the Agent: it lists the operator's Higgsfield projects through the CLI and matches the show's name, so it works whichever agent or model is in use. The Agent may still mention a missing link in chat.
- **A public project gets a warning.** When a show is linked, the app reads the project's community publication state (`project publication get`) once and warns if it has been published. That is the only privacy check the CLI allows; whether a project is shared otherwise stays the operator's to check in the web app. The app never publishes, unpublishes or changes sharing.
- **A missing link never blocks a render.** The show's screen says "No Higgsfield project linked", with the name to use and a reminder to set it private, and the price card says the same in one line. Takes made before the link are filed once it is made.
- **A take keeps its Higgsfield name in this app**, as its name and inside its stored file name. Review Room gives files their shot-code names and keeps the Higgsfield name in metadata. Inside the Higgsfield project, items keep Higgsfield's names.
- **Filing never holds up a take.** The render is paid for and the take lands as normal. If filing fails, or the show has no linked project yet, the take is **not filed**, and filing alone is tried again later. A render is never retried for filing.
- **Renders made by Claude in a chat (MCP, Unlimited) are filed when they reach this app** (import or "add render"), through the same path as the app's own renders.
- **Folders are followed by id.** The app remembers the project's id for the show and the id of each folder it makes. A folder renamed or moved on higgsfield.ai keeps working. A deleted one is made again the next time the app files there. The app never renames, moves or deletes anything on Higgsfield.
- **Old takes are back-filled once per show**, in a run the operator starts after seeing the count.
- **The CLI cannot render into a project or use Unlimited**, so app renders are always filed after they finish, never made inside the project.
