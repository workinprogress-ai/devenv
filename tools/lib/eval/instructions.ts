// instructions.ts — the instruction text an eval arm gives the agent, built by the
// same composition function production loads. The layer files are read by the shared
// core module so the composition function itself stays pure.
export {
  INSTRUCTIONS_FILE,
  PROVIDED_RULES_FILE,
  FORK_RULES_FILE,
  CUSTOM_RULES_FILE,
  readComposeInput,
  resolveInstructions,
} from "../core/instruction-layers.ts";
