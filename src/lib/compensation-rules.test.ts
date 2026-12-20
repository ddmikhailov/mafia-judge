import { describe, expect, it } from "vitest";
import {
  cil,
  ciw,
  compensationBase,
  compensationForGame,
  compensationI,
  type CompensationGame,
} from "./compensation-rules";

const qualifying = (redResult: CompensationGame["redResult"]): CompensationGame => ({
  role: "CIVILIAN",
  eliminationReason: "SHOT",
  nightNumber: 2,
  redResult,
});

describe("compensation", () => {
  it.each([[5, 2], [6, 2], [7, 3], [8, 3], [9, 4], [10, 4]])("distance %i has base %i", (distance, expected) => {
    expect(compensationBase(distance)).toBe(expected);
  });
  it.each([4, 11, 5.5, NaN])("rejects invalid distance %s", (distance) => {
    expect(() => compensationBase(distance)).toThrow();
  });
  it("rounds each seven-game award to thousandths before summing", () => {
    const base = compensationBase(7);
    expect([1, 2, 3, 4, 5].map(i => [cil(i, base), ciw(i, base)])).toEqual([
      ["0.167", "0.083"], ["0.333", "0.167"], ["0.5", "0.25"], ["0.5", "0.333"], ["0.5", "0.4"],
    ]);
  });
  it("calculates Cil and cap", () => {
    expect(cil(1)).toBe("0.25");
    expect(cil(2)).toBe("0.5");
    expect(cil(5)).toBe("0.5");
  });
  it("calculates Ciw and cap", () => {
    expect(ciw(1)).toBe("0.125");
    expect(ciw(2)).toBe("0.25");
    expect(ciw(9)).toBe("0.4");
  });
  it("does not qualify black roles or vote exits", () => {
    expect(compensationI([{ ...qualifying("LOSS"), role: "MAFIA" }, { ...qualifying("LOSS"), eliminationReason: "VOTE" }])).toBe(0);
  });
  it("assigns Ciw for RED win and Cil for RED loss", () => {
    expect(compensationForGame(qualifying("WIN"), 2)).toEqual({ kind: "CALCULATED", points: "0.25", formula: "CIW" });
    expect(compensationForGame(qualifying("LOSS"), 2)).toEqual({ kind: "CALCULATED", points: "0.5", formula: "CIL" });
  });
  it("blocks qualifying DRAW", () => expect(compensationForGame(qualifying("DRAW"), 1)).toEqual({ kind: "REQUIRES_MANUAL_DECISION" }));
  it("covers the two-kill example with compensation total 0.75", () => {
    const games = [qualifying("LOSS"), qualifying("WIN"), { ...qualifying("LOSS"), eliminationReason: "VOTE" }];
    const i = compensationI(games);
    const totals = games.map((game) => compensationForGame(game, i)).flatMap((item) => item.kind === "CALCULATED" ? [Number(item.points)] : []);
    expect(i).toBe(2);
    expect(totals.reduce((sum, value) => sum + value, 0)).toBe(0.75);
  });
});
