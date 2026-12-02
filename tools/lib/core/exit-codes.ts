// exit-codes.ts — suite-wide exit-code contract (port of error-handling.bash
// constants). The names and values are load-bearing: tests across
// the suite assert on these numeric outcomes.
export const EXIT_SUCCESS = 0;
export const EXIT_GENERAL_ERROR = 1;
export const EXIT_MISUSE = 2;
export const EXIT_CONFLICT = 3;
export const EXIT_API_FAILURE = 4;
// Ambiguity (multiple equally valid candidates, no default): tool-local
// convention (issue-artifact-select rule 4).
export const EXIT_AMBIGUITY = 5;
// A declaration source the tool must trust could not be read (unparseable
// file, invalid entry): distinct from "undeclared" (1) so a caller never
// mistakes a broken reader for an unjudged command. Tool-local convention
// (command-tier).
export const EXIT_READER_FAILURE = 6;
