import { alien } from "./alien";
import type { GameType } from "@/lib/types";

type SheetSystem = { name: GameType; block: string; expand: (content: string) => string };
export const sheetSystems: readonly SheetSystem[] = [alien];

export function expandSystemSheets(content: string) {
  return sheetSystems.reduce((text, system) => system.expand(text), content);
}
