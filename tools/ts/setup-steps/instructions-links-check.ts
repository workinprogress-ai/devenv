#!/usr/bin/env node
// instructions-links-check.ts — provision step: after the link steps, verify that both host
// instruction links (~/.claude/CLAUDE.md and ~/.copilot/copilot-instructions.md) resolve to the
// current composed file, and name any that do not.
//
// Instructions fail open when the composed file is missing or a link points elsewhere (the host
// simply loads less), so this check is the mitigation: it warns, and never fails bootstrap. It
// must run after the link steps because the compose step runs before them and cannot see the
// links. A path that is a real file is a fork's own file, which the link steps leave untouched,
// so it is skipped.

import { toolbox, home } from "./lib.ts";
import { checkInstructionLinks, linkWarnings } from "../../lib/core/instruction-layers.ts";

const warnings = linkWarnings(checkInstructionLinks(toolbox(), home()));
for (const w of warnings) console.error(`WARNING: ${w}`);
console.log(warnings.length === 0 ? "instructions-links-check: ok" : `instructions-links-check: ${warnings.length} link(s) need attention`);
