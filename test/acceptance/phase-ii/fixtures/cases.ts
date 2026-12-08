import { renameAndMove } from "./rename-and-move.ts";
import { sourceEdits } from "./source-edits.ts";

export const transformations = [...sourceEdits, ...renameAndMove];
