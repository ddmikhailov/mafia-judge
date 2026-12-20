import { describe, it, expect } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { prisma } from "./prisma";
import { createTournament, regenerateSeating, updateSeating, confirmSeating } from "./tournament-service";
import { getGameSnapshot, performGameAction, type GameCommand } from "./game-service";
import {
  closeGameScoring, finalizeTournament, getGameScoringSnapshot, getTournamentResults,
  overrideGameScore, recordDrawLot,
} from "./scoring-service";
import { buildTournamentWorkbook } from "./excel-export";

async function playGame(gameId: string, redWins: boolean) {
  const act = (command: GameCommand) => performGameAction(gameId, command);
  const exit = async () => {
    await act({ type: "COMPLETE_FINAL_SPEECH" });
    await act({ type: "COMPLETE_PROTOCOL" });
  };
  const day = async (alive: number, nomineeSeat: number) => {
    await act({ type: "ADD_NOMINATION", nomineeSeat });
    await act({ type: "COMPLETE_SPEECH" });
    await act({ type: "ADD_NOMINATION", nomineeSeat: 6 });
    for (let i = 1; i < alive; i++) await act({ type: "COMPLETE_SPEECH" });
    await act({ type: "RECORD_VOTE", votes: [alive - 1, 1] });
    await exit();
  };
  const night = async (targetSeat: number | null) => {
    await act({ type: "NIGHT_SHOT", targetSeat });
    await act({ type: "DON_CHECK", targetSeat: 4 });
    await act({ type: "SHERIFF_CHECK", targetSeat: 1 });
  };
  for (const [seatNumber, role] of [[1, "DON"], [2, "MAFIA"], [3, "MAFIA"], [4, "SHERIFF"]] as const) {
    await act({ type: "ASSIGN_ROLE", seatNumber, role });
  }
  await act({ type: "START_GAME" });
  await act({ type: "ADVANCE_FIRST_NIGHT" });
  await act({ type: "ADVANCE_FIRST_NIGHT" });
  await day(10, redWins ? 3 : 10);
  await night(5);
  await act({ type: "BLACK_TRIPLE", selectedSeats: [1, 2, 6] });
  await exit();
  await day(8, redWins ? 2 : 9);
  await night(redWins ? null : 8);
  if (redWins) await day(7, 1);
  else await exit();
  expect((await getGameSnapshot(gameId))?.pendingWinner).toBe(redWins ? "RED" : "BLACK");
  await act({ type: "CONFIRM_WINNER" });
  const game = await getGameScoringSnapshot(gameId);
  await closeGameScoring(gameId, game.seats.map(seat => ({
    gameSeatId: seat.id, judgeAdditionalPoints: seat.seatNumber === 4 ? "0.3" : "0",
  })), false);
}

async function finalizeWithLots(tournamentId: string) {
  const result = await finalizeTournament(tournamentId);
  if (result.status === "REQUIRES_DRAW_LOT") {
    for (const group of result.groups) {
      await recordDrawLot({ tournamentId, orderedPlayerIds: group, reason: "Test lot" });
    }
  }
  expect(await finalizeTournament(tournamentId)).toEqual({ status: "FINALIZED" });
}

const localTestDb = process.env.DATABASE_URL && ["localhost", "127.0.0.1"].includes(new URL(process.env.DATABASE_URL).hostname);
describe.runIf(Boolean(localTestDb))("Seven-game minicup", () => {
  it("plays seven games, checks 70 scores, applies B=3, exports and recalculates", async () => {
    const { id } = await createTournament({
      name: "7-round QA " + crypto.randomUUID(), roundCount: 7,
      nicknames: Array.from({ length: 10 }, (_, i) => "Seat " + (i + 1)),
    });
    const initial = (await getTournamentResults(id))!;
    const ids = initial.players.map(p => p.playerId);
    try {
      expect(initial).toMatchObject({ roundCount: 7, compensationDistance: 7 });
      expect(initial.rounds).toHaveLength(7);
      await expect(regenerateSeating(initial.rounds[1].id)).rejects.toThrow("предыдущий");
      for (const round of initial.rounds) {
        await regenerateSeating(round.id);
        const order = [...ids];
        // Seat 5 takes the first shot. Two players are shot twice, three once.
        const target = [4, 4, 5, 6, 7, 8, 5][round.number - 1];
        [order[4], order[target]] = [order[target], order[4]];
        await updateSeating(round.id, order);
        await confirmSeating(round.id);
        await playGame(round.game!.id, round.number % 2 === 1);
        const saved = (await getTournamentResults(id))!;
        expect(saved.scoringStatus).toBe(round.number === 7 ? "READY_TO_FINALIZE" : "ACTIVE");
        if (round.number < 7) {
          expect((await finalizeTournament(id)).status).toBe("INCOMPLETE_GAMES");
          await expect(buildTournamentWorkbook(id)).rejects.toThrow("финализации");
        }
      }
      await finalizeWithLots(id);
      const final = (await getTournamentResults(id))!;
      expect(final.scores.map(s => s.finalRank).sort((a, b) => a! - b!)).toEqual([1,2,3,4,5,6,7,8,9,10]);
      expect(final.rounds.flatMap(r => r.game!.scores)).toHaveLength(70);
      const expected = [3, 3, 3, 6.1, 5.6, 5.434, 4.717, 4.633, 4.717, 4];
      for (const [i, playerId] of ids.entries()) {
        const score = final.scores.find(s => s.playerId === playerId)!;
        expect(score.gamesPlayed).toBe(7);
        expect(Number(score.total)).toBeCloseTo(expected[i], 6);
      }
      const book = await buildTournamentWorkbook(id);
      expect(book.rowCounts).toEqual([11, 71]);
      const zip = unzipSync(new Uint8Array(await book.toBuffer()));
      const sheet = strFromU8(zip["xl/worksheets/sheet1.xml"]);
      expect((sheet.match(/<c\b/g) ?? [])).toHaveLength(11 * 15);
      expect(strFromU8(zip["xl/sharedStrings.xml"] ?? zip["xl/worksheets/sheet1.xml"])).toContain("Игра 7");
      expect(strFromU8(zip["xl/worksheets/sheet2.xml"]).match(/<row\b/g)).toHaveLength(71);
      const last = final.rounds[6].game!;
      await expect(overrideGameScore({ gameId: last.id, gameSeatId: last.seats[3].id,
        judgeAdditionalPoints: "0.3", manualCompensationPoints: "0.5", reason: "Ineligible award" })).rejects.toThrow("при ничьей");
      await overrideGameScore({ gameId: last.id, gameSeatId: last.seats[3].id,
        judgeAdditionalPoints: "0.4", reason: "Correction in game seven" });
      await expect(buildTournamentWorkbook(id)).rejects.toThrow("финализации");
      expect(await prisma.tournamentScore.count({ where: { tournamentId: id, drawLotOrder: { not: null } } })).toBe(0);
      await finalizeWithLots(id);
      const updated = (await getTournamentResults(id))!;
      expect(Number(updated.scores.find(s => s.playerId === ids[3])!.total)).toBe(6.2);
    } finally {
      await prisma.tournament.delete({ where: { id } });
      await prisma.player.deleteMany({ where: { id: { in: ids } } });
    }
  }, 120_000);
});
