import { describe, expect, it } from 'vitest';
import { applyAction, BOT_LEVELS, chooseAction, evaluate, type Card, chooseDraw, chooseExchange, createGame, layoutFor, legalPlays, LEVEL_PARAMS, makeRand, type BotLevel, type GameConfig, type GivenCard, type PlayTrace } from '../src';
import { fin, peg, ring, scenario, start } from './helpers';

/** Experte ohne Vorausschau: prüft die Ein-Zug-Regeln zum Kartentausch isoliert (die Vorausschau bewertet solche Stellungen eigenständig). */
const EXPERT_1PLY = { ...LEVEL_PARAMS.expert, lookahead: undefined, blockade: undefined };
/** Experte ohne die Tausch- und Abwurfterme (Vergleichsbasis) */
const EXPERT_PLAIN = { ...EXPERT_1PLY, forceDump: undefined, giftPlayable: undefined, giftTactic: undefined };

/** Spielt ein komplettes Spiel; `levels[p]` ist die Stufe von Spieler p. Liefert die Gewinner. */
function playGame(cfg: GameConfig, levels: BotLevel[], seed: number): number[] {
  let s = createGame(cfg, seed);
  const rand = makeRand(seed + 1000);
  for (let i = 0; i < 50000 && s.phase !== 'finished'; i++) {
    if (s.phase === 'exchange') {
      for (let p = 0; p < cfg.players; p++) s = applyAction(s, layoutFor(s.config).teams ? chooseExchange(s, p, levels[p]!, rand) : chooseDraw(s, p, rand));
    } else {
      s = applyAction(s, chooseAction(s, s.current, levels[s.current]!, rand));
    }
  }
  if (s.phase !== 'finished') throw new Error('Spiel nicht beendet');
  return s.winners!;
}

describe('Sperre', () => {
  const layout = layoutFor({ players: 4 });
  const score = (pegs: Parameters<typeof evaluate>[0], block: number) => evaluate(pegs, layout, 0, 0, 0.5, undefined, block);
  const pegsOf = (pos: Record<number, ReturnType<typeof ring>>) => scenario({ players: 4 }, { pegs: pos }).pegs;

  it('Sperre vor einer gegnerischen Kugel zählt als Vorteil', () => {
    const pegs = pegsOf({ [peg(0, 0)]: ring(0), [peg(1, 0)]: ring(60) });
    expect(score(pegs, 50)).toBeGreaterThan(score(pegs, 0));
  });

  it('Sperre vor einer Partnerkugel zählt als Nachteil', () => {
    const pegs = pegsOf({ [peg(0, 0)]: ring(0), [peg(2, 0)]: ring(60) });
    expect(score(pegs, 50)).toBeLessThan(score(pegs, 0));
  });

  it('Gegner, der die Sperre nicht mehr passiert, zählt nicht', () => {
    // Farbe 1 steht kurz vor ihrem Startfeld 16 (Fortschritt 63): die Sperre auf 0 liegt nicht mehr auf ihrem Weg
    const pegs = pegsOf({ [peg(0, 0)]: ring(0), [peg(1, 0)]: ring(15) });
    expect(score(pegs, 50)).toBe(score(pegs, 0));
  });

  it('Sperre ohne gelaufene Runde endet, sobald die Kugel ihre Runde vollendet hat', () => {
    const pegs = pegsOf({ [peg(0, 0)]: { t: 'ring', f: 0, lap: true }, [peg(1, 0)]: ring(60) });
    expect(score(pegs, 50)).toBe(score(pegs, 0));
  });

  it('Experte mit Sperrterm gibt die Sperre frei, wenn der Partner dahinter wartet', () => {
    const s = scenario(
      { players: 4 },
      { pegs: { [peg(0, 0)]: ring(0), [peg(0, 1)]: ring(20), [peg(2, 0)]: ring(60) }, hands: [['5'], ['A'], ['A'], ['A']] },
    );
    expect(legalPlays(s, 0).length).toBeGreaterThan(1);
    const a = chooseAction(s, 0, { ...EXPERT_1PLY, block: 100 }, makeRand(1));
    expect(applyAction(s, a).pegs.find((p) => p.id === peg(0, 0))!.pos).toEqual(ring(5));
  });
});

describe('Erzwungener Abwurf', () => {
  /** Farbe `c` hat drei Kugeln im Haus und eine auf Feld 62, zwei Felder vor meiner Sperre auf Feld 0. */
  const stuck = (c: number) => ({ [peg(c, 0)]: ring(62), [peg(c, 1)]: fin(0), [peg(c, 2)]: fin(1), [peg(c, 3)]: fin(2) });
  /** `bait`: ein Schlag mit der Sperrkugel (Feld 5) bzw. mit der anderen Kugel (Feld 25) lockt zum jeweils anderen Zug. */
  const pick = (who: number, forceDump = 200, bait = false) => {
    const hands: Card[][] = [['5'], ['A'], ['A'], ['A']];
    hands[who] = ['2', '3', '5', '6', '8'];
    const s = scenario({ players: 4 }, { pegs: { [peg(0, 0)]: ring(0), [peg(0, 1)]: ring(20), ...stuck(who), ...(bait ? { [peg(3, 0)]: ring(who === 1 ? 5 : 25) } : {}) }, hands });
    const a = chooseAction(s, 0, { ...EXPERT_1PLY, forceDump }, makeRand(1));
    return applyAction(s, a).pegs.find((p) => p.id === peg(0, 0))!.pos;
  };

  it('Behält die Sperre, wenn der Gegner dahinter sonst abwerfen muss', () => {
    expect(pick(1, 200, true)).toEqual(ring(0));
    expect(pick(1, 0, true)).toEqual(ring(5)); // ohne den Term schlägt der Bot mit der Sperrkugel
  });

  it('Gibt die Sperre frei, wenn sonst der Partner abwerfen muss', () => {
    expect(pick(2, 1000, true)).toEqual(ring(5));
    expect(pick(2, 0, true)).toEqual(ring(0)); // ohne den Term schlägt der Bot mit der anderen Kugel
  });
});

describe('Sperrgefahr', () => {
  // Spieler 0 hat nur Kugeln im Heim und im Haus, die Königin (Spieler 2, mein Partner) steht mit ihrer letzten Ringkugel auf 57,
  // sieben Felder vor Feld 0. Der Partner (Spieler 0) hält zwei Könige (bekannt) und würde mit einem König eine Sperre setzen.
  const setup = () => {
    const s = scenario(
      { players: 4 },
      { pegs: { [peg(0, 0)]: fin(2), [peg(0, 1)]: fin(1), [peg(2, 0)]: ring(57), [peg(2, 1)]: fin(0), [peg(2, 2)]: fin(1), [peg(2, 3)]: fin(2) }, hands: [['6', 'K', '9', 'K'], ['A'], ['5', '6', '5', '10'], ['A']], current: 2 },
    );
    s.given = [{ from: 2, to: 0, card: 'K' }, { from: 0, to: 2, card: '10' }];
    return s;
  };

  it('Läuft mit der erhaltenen 10 über das Startfeld des Partners, bevor er mit dem König sperrt', () => {
    expect(chooseAction(setup(), 2, { ...LEVEL_PARAMS.expert, lookahead: undefined }, makeRand(1)).card).toBe('10');
  });
});

describe('Sperrgefahr mit Rest-4', () => {
  // Gelb (Spieler 2) hat nur eine Ringkugel auf 49, 15 Felder vor Rots Startfeld 0. Rot hält sicher ein Ass (Tauschkarte).
  // Mit einer zweiten 4 auf der Hand zieht Gelb später bei Bedarf zurück: er muss nicht jetzt rückwärts ziehen.
  it('Zieht nicht vorsorglich rückwärts, wenn noch eine 4 auf der Hand bleibt', () => {
    const s = scenario(
      { players: 4 },
      { pegs: { [peg(0, 0)]: fin(3), [peg(2, 0)]: ring(49), [peg(3, 0)]: ring(12) }, hands: [['J', '7', 'A'], [], ['4', '4', '7'], ['6', '2', 'J']], current: 2 },
    );
    s.given = [{ from: 0, to: 2, card: '7' }, { from: 2, to: 0, card: 'A' }];
    const a = chooseAction(s, 2, LEVEL_PARAMS.expert, makeRand(1));
    expect(a.moves.every((m) => m.t !== 'move' || m.steps > 0)).toBe(true);
  });
});

describe('Kartentausch mit Sperre', () => {
  const setup = () => {
    // Partner (Spieler 2) steht mit der letzten Kugel 2 Felder vor meiner Sperre auf Feld 0, die übrigen Kugeln sind im Haus
    const s = scenario(
      { players: 4 },
      { pegs: { [peg(0, 0)]: ring(0), [peg(2, 0)]: ring(62), [peg(2, 1)]: fin(0), [peg(2, 2)]: fin(1), [peg(2, 3)]: fin(2) }, hands: [['10', '4', '3'], ['A'], ['2', '3', '5', '6', '8'], ['A']] },
    );
    return s;
  };

  it('Gibt dem Partner eine Karte, die er trotz meiner Sperre spielen kann', () => {
    expect(chooseExchange(setup(), 0, 'expert', makeRand(1)).card).toBe('4'); // rückwärts
  });

  it('Ohne den Term gibt er die höhere Karte, die der Partner nicht spielen kann', () => {
    expect(chooseExchange(setup(), 0, EXPERT_PLAIN, makeRand(1)).card).toBe('10');
  });
});

describe('Kartentausch mit eigener Sperre auf dem Startfeld', () => {
  // Gelb (Spieler 2) hat beide Restkugeln im Heim und einen König: seine Kugel steht danach auf Feld 32 und sperrt Rot (Kugel auf Feld 24)
  const setup = () =>
    scenario(
      { players: 4 },
      {
        pegs: { [peg(0, 0)]: fin(1), [peg(0, 1)]: fin(3), [peg(0, 2)]: ring(24), [peg(2, 0)]: fin(2), [peg(2, 1)]: fin(0) },
        hands: [['9', '10', 'K', 'Q'], ['A'], ['K', '3', '6', 'Q'], ['A']],
        current: 2,
      },
    );

  it('Gibt dem Partner eine kleine Karte, die er vor der Sperre noch spielen kann, statt der gesperrten Dame', () => {
    expect(chooseExchange(setup(), 2, 'expert', makeRand(1)).card).toBe('6');
  });
});

describe('Kartentausch mit Schlag', () => {
  // Partner (Spieler 2) hat eine freie Fahrt; eine gegnerische Kugel (Farbe 1) steht 5 Felder vor ihm kurz vor ihrem Haus
  const setup = () =>
    scenario(
      { players: 4 },
      { pegs: { [peg(0, 0)]: ring(0), [peg(2, 0)]: ring(40), [peg(1, 0)]: ring(45) }, hands: [['10', '5', '3'], ['A'], ['2', '3', '6', '8', '9'], ['A']] },
    );

  it('Gibt dem Partner die Karte, mit der er die gegnerische Kugel schlagen kann', () => {
    expect(chooseExchange(setup(), 0, 'expert', makeRand(1)).card).toBe('5');
  });

  it('Ohne den Term gibt er die höchste Karte', () => {
    expect(chooseExchange(setup(), 0, EXPERT_PLAIN, makeRand(1)).card).toBe('10');
  });
});

describe('Bots', () => {
  it('Alle Stufen spielen ein Teamspiel und ein Einzelspiel legal bis zum Ende', () => {
    for (const level of BOT_LEVELS) {
      expect(playGame({ players: 4 }, Array(4).fill(level), 3).length).toBe(2);
      expect(playGame({ players: 3 }, Array(3).fill(level), 3).length).toBe(1);
    }
  });

  it('Sind deterministisch bei gleichem Seed', () => {
    expect(playGame({ players: 4 }, Array(4).fill('expert'), 8)).toEqual(playGame({ players: 4 }, Array(4).fill('expert'), 8));
  });

  describe('4 rückwärts kurz vor dem Haus', () => {
    // Nur Rückwärts-4 (Regel), Kugel 1 Feld vor dem Startfeld, Hand reicht ohne die 4 ins Haus
    const config = { players: 4, rules: { fourDirection: 'backward' as const } };
    const play = (hand: Card[], other: boolean) => {
      const pegs = { [peg(0, 0)]: ring(63), ...(other ? { [peg(0, 1)]: ring(20) } : {}) };
      const s = scenario(config, { pegs, hands: [hand, ['5'], ['5'], ['5']] });
      return chooseAction(s, 0, 'expert', makeRand(1));
    };

    it('geht nicht zurück, wenn danach die Handkarten nicht mehr ins Haus passen', () => {
      // vor der 4: 3 reicht (2..5); nach der 4 zurück (5 Felder bis zum Start): 3 zu kurz
      const a = play(['4', '3'], true);
      expect(a.card).toBe('3');
    });
  });

  describe('4 rückwärts über das Startfeld', () => {
    const back = (hand: Card[]) => {
      const s = scenario({ players: 4 }, { pegs: { [peg(0, 0)]: ring(2), [peg(1, 0)]: ring(30) }, hands: [hand, ['5'], ['5'], ['5']] });
      const a = chooseAction(s, 0, 'expert', makeRand(1));
      return a.card === '4' && (a.moves[0] as { steps: number }).steps < 0;
    };

    it('nicht, wenn die Restkarten ins Haus nicht reichen oder darüber hinausschießen', () => {
      expect(back(['4', '8', '9'])).toBe(false); // 2 bis zum Start + 4 Hausplätze = höchstens 6
      expect(back(['4', '10', 'Q'])).toBe(false);
    });

    it('wenn eine Karte oder Kombination der Restkarten genau ins Haus passt', () => {
      expect(back(['4', '3', '9'])).toBe(true); // 3 reicht (Hausplatz 1)
      expect(back(['4', '2', '2'])).toBe(true); // Kombination: 2 + 2 = 4 → Hausplatz 2
    });
  });

  it('4 rückwärts vom Startfeld, wenn die Restkarten die Kugel genau aufs Startfeld zurückbringen (Log Zug 133)', () => {
    // Gelb: Hausplätze 2 und 3 besetzt, Kugel auf dem Startfeld, Hand 4 4 8. Mit 4 zurück, 4 vor (oder -4, -4, +8) steht die Kugel
    // mit Runden-Flag auf dem Startfeld, statt mit +4, +4, +8 noch 48 Felder vom Haus entfernt zu sein.
    const pegs = { [peg(2, 0)]: fin(3), [peg(2, 1)]: fin(2), [peg(2, 2)]: ring(start(2)), [peg(1, 0)]: ring(14), [peg(3, 0)]: ring(41) };
    const s = scenario({ players: 4 }, { pegs, hands: [['5'], ['2', '10', 'J'], ['4', '4', '8'], ['8', '8', '4']], current: 2 });
    const trace: PlayTrace[] = [];
    const a = chooseAction(s, 2, 'expert', makeRand(1), trace);
    expect(a.card).toBe('4');
    expect((a.moves[0] as { steps: number }).steps).toBe(-4);
    const back = trace.find((t) => t.play.card === '4' && t.play.moves.some((m) => m.t === 'move' && m.steps < 0))!;
    expect(back.terms['Rückwärts über Start'] ?? 0).toBe(0);
  });

  it('Joker als 4 vom Startfeld zurück nur, wenn die Einfahrt ins Haus frei ist', () => {
    // Hausplatz 0 besetzt: die letzte Kugel käme nach dem Sprung auf +60 nicht ins Haus (Log-Aktion 185)
    const pegs = { [peg(0, 0)]: fin(3), [peg(0, 1)]: fin(2), [peg(0, 2)]: fin(0), [peg(0, 3)]: ring(0), [peg(1, 0)]: ring(40) };
    const s = scenario({ players: 4 }, { pegs, hands: [['8', '6', '5', '2', 'JOKER'], ['5'], ['5'], ['5']] });
    const a = chooseAction(s, 0, 'expert', makeRand(1));
    expect(a.moves.some((m) => m.t === 'move' && m.steps < 0)).toBe(false);
  });

  it('Joker als 4 vom Startfeld zurück, wenn eine 7 Hauskugeln aufrückt und die Ringkugel genau einfährt', () => {
    // Hausplätze 0, 1, 3 besetzt: 7 = 1 (Platz 1 -> 2) + 1 (Platz 0 -> 1) + 5 (4 bis Start + Hausplatz 0)
    const pegs = { [peg(0, 0)]: fin(0), [peg(0, 1)]: fin(1), [peg(0, 2)]: fin(3), [peg(0, 3)]: ring(0), [peg(1, 0)]: ring(40) };
    const s = scenario({ players: 4 }, { pegs, hands: [['4', '7'], ['5'], ['5'], ['5']] });
    const trace: PlayTrace[] = [];
    chooseAction(s, 0, 'expert', makeRand(1), trace);
    const back = trace.find((t) => t.play.card === '4' && t.play.moves.some((m) => m.t === 'move' && m.steps < 0))!;
    expect(back.terms['Rückwärts über Start'] ?? 0).toBe(0);
    // Ohne passende 7-Aufteilung (Platz 0, 2, 3 besetzt, 7 reicht nicht) bleibt der Abzug
    const pegs2 = { ...pegs, [peg(0, 1)]: fin(2) };
    const s2 = scenario({ players: 4 }, { pegs: pegs2, hands: [['4', '7'], ['5'], ['5'], ['5']] });
    const trace2: PlayTrace[] = [];
    chooseAction(s2, 0, 'expert', makeRand(1), trace2);
    const back2 = trace2.find((t) => t.play.card === '4' && t.play.moves.some((m) => m.t === 'move' && m.steps < 0))!;
    expect(back2.terms['Rückwärts über Start']).toBeLessThan(0);
  });

  it('Experte schlägt eine gegnerische Kugel, wenn es geht', () => {
    const s = scenario(
      { players: 4 },
      { pegs: { [peg(0, 0)]: ring(0), [peg(1, 0)]: ring(5) }, hands: [['5', '2'], ['A'], ['A'], ['A']] },
    );
    const a = chooseAction(s, 0, 'expert', makeRand(1));
    expect(a.card).toBe('5');
    expect(applyAction(s, a).pegs.find((p) => p.id === peg(1, 0))!.pos).toEqual({ t: 'home' });
  });

  it('Experte schlägt keine eigene Kugel, wenn eine Alternative besteht', () => {
    const s = scenario(
      { players: 4 },
      { pegs: { [peg(0, 0)]: ring(0), [peg(0, 1)]: ring(5) }, hands: [['5', '2'], ['A'], ['A'], ['A']] },
    );
    const a = chooseAction(s, 0, 'expert', makeRand(1));
    expect(applyAction(s, a).pegs.find((p) => p.id === peg(0, 1))!.pos).not.toEqual({ t: 'home' });
  });

  it('Experte gibt dem Partner beim Tausch die beste Karte, nicht die schwächste', () => {
    const s = createGame({ players: 4 }, 5);
    s.hands[0] = ['JOKER', 'A', '2', '3', '9', 'K'];
    s.pegs.find((p) => p.id === peg(2, 0))!.pos = ring(32); // Partner ist schon unterwegs
    s.pegs.find((p) => p.id === peg(0, 0))!.pos = ring(0); // ich habe selbst eine Kugel im Spiel
    expect(chooseExchange(s, 0, 'expert', makeRand(1)).card).toBe('JOKER'); // die beste Karte; ich behalte A und K zum Rauskommen
    expect(chooseExchange(s, 0, 'advanced', makeRand(1)).card).toBe('2'); // ohne Partner-Logik
  });

  it('Experte gibt dem Partner einen Starter (König zuerst), wenn dessen Kugeln noch alle im Heim sind', () => {
    const s = createGame({ players: 4 }, 5);
    s.hands[0] = ['A', 'K', '2', '3', '9', '5'];
    s.pegs.find((p) => p.id === peg(0, 0))!.pos = ring(0);
    expect(chooseExchange(s, 0, 'expert', makeRand(1)).card).toBe('K');
  });

  it('Ohne Kugel im Spiel gibt der Bot mit König/Ass und Joker den Joker an den Partner', () => {
    for (const level of ['intermediate', 'advanced', 'expert'] as const) {
      for (const starter of ['K', 'A'] as const) {
        const s = createGame({ players: 4 }, 5);
        s.hands[0] = ['JOKER', starter, '2', '3', '9', '5'];
        expect(chooseExchange(s, 0, level, makeRand(1)).card).toBe('JOKER');
      }
    }
  });

  it('Experte gibt seinen einzigen Starter nur ab, wenn er selbst schon eine Kugel auf dem Ring hat', () => {
    const s = createGame({ players: 4 }, 5);
    s.hands[0] = ['A', '2', '3', '9', '5', '6'];
    expect(chooseExchange(s, 0, 'expert', makeRand(1)).card).toBe('9'); // alle Kugeln im Heim: Ass behalten
    s.pegs.find((p) => p.id === peg(0, 0))!.pos = ring(0);
    expect(chooseExchange(s, 0, 'expert', makeRand(1)).card).toBe('A');
  });

  it('Ist der Empfänger fertig und spielt als Erster für mich, gibt der Bot ihm den einzigen Starter, wenn der Empfänger für ihn herauskommt', () => {
    const s = createGame({ players: 4 }, 5);
    for (let i = 0; i < 4; i++) s.pegs.find((p) => p.id === peg(0, i))!.pos = fin(i); // Spieler 0 ist fertig und spielt für Spieler 2
    s.current = 0;
    s.hands[2] = ['K', '2', '3', '9', '5', '6'];
    s.hands[0] = ['2', '3', '4', '5', '6', '9']; // kein Starter: würde alles abwerfen
    const without = { ...LEVEL_PARAMS.expert, keepLastStarter: false };
    expect(chooseExchange(s, 2, without, makeRand(1)).card).toBe('K');
    expect(chooseExchange(s, 2, 'expert', makeRand(1)).card).toBe('K'); // der fertige Partner spielt zuerst und kommt für ihn heraus
    s.current = 2; // Spieler 2 spielt zuerst: den einzigen Starter behält er in beiden Fällen
    expect(chooseExchange(s, 2, without, makeRand(1)).card).not.toBe('K');
    expect(chooseExchange(s, 2, 'expert', makeRand(1)).card).not.toBe('K');
  });

  it('Der Tausch wird gemerkt und nach dem Spielen der Karte vergessen', () => {
    let s = createGame({ players: 4 }, 5);
    s.hands = [['K', '2'], ['5', '3'], ['9', '4'], ['6', '7']];
    for (let c = 0; c < 4; c++) s.pegs.find((p) => p.id === peg(c, 0))!.pos = ring(c * 16); // alle können ziehen
    for (let p = 0; p < 4; p++) s = applyAction(s, { t: 'exchange', player: p, card: s.hands[p]![1]! });
    expect(s.given!.map(({ from, to, card }) => ({ from, to, card }))).toEqual([
      { from: 0, to: 2, card: '2' },
      { from: 1, to: 3, card: '3' },
      { from: 2, to: 0, card: '4' },
      { from: 3, to: 1, card: '7' },
    ]);
    const me = s.current;
    const received = s.given!.find((g) => g.to === me)!.card;
    const play = legalPlays(s, me).find((pl) => pl.card === received);
    if (!play) throw new Error('Testaufbau: erhaltene Karte nicht spielbar');
    s = applyAction(s, { t: 'play', player: me, card: received, moves: play.moves });
    expect(s.given!.some((g) => g.to === me && g.card === received)).toBe(false);
    expect(s.given!.filter((g) => g.to !== me).length).toBeGreaterThan(0);
  });

  it('Experte spielt die vom Partner erhaltene Karte möglichst spät', () => {
    const s = scenario({ players: 4 }, { pegs: { [peg(0, 0)]: ring(0) }, hands: [['9', '8'], ['A'], ['A'], ['A']] });
    expect(chooseAction(s, 0, 'expert', makeRand(1)).card).toBe('9');
    s.given = [{ from: 2, to: 0, card: '9' }];
    expect(chooseAction(s, 0, 'expert', makeRand(1)).card).toBe('8');
  });

  it('Experte spielt die erhaltene Karte sofort, wenn sie eine Kugel ins Zielhaus bringt', () => {
    // Drei Kugeln auf Zielhaus-Platz 1..3, die letzte 4 Felder vor dem Start: die erhaltene 5 macht fertig, die 4 nicht
    const s = scenario(
      { players: 4 },
      {
        pegs: { [peg(0, 0)]: { t: 'fin', s: 1 }, [peg(0, 1)]: { t: 'fin', s: 2 }, [peg(0, 2)]: { t: 'fin', s: 3 }, [peg(0, 3)]: ring(60) },
        hands: [['5', '4'], ['A'], ['A'], ['A']],
      },
    );
    s.given = [{ from: 2, to: 0, card: '5' }];
    expect(chooseAction(s, 0, 'expert', makeRand(1)).card).toBe('5');
  });

  it('Experte spielt die erhaltene Karte sofort, wenn sie eine gegnerische Kugel schlägt', () => {
    // Gegnerkugel (Spieler 1) 5 Felder vor meiner Kugel: nur die erhaltene 5 schlägt sie
    const s = scenario(
      { players: 4 },
      { pegs: { [peg(0, 0)]: ring(10), [peg(1, 0)]: ring(15) }, hands: [['5', '8'], ['A'], ['A'], ['A']] },
    );
    s.given = [{ from: 2, to: 0, card: '5' }];
    expect(chooseAction(s, 0, 'expert', makeRand(1)).card).toBe('5');
  });

  it('Experte räumt mit der 7 im Zielhaus auf, statt eine Kugel mit der nächsten Karte lückenhaft einzuziehen', () => {
    // Haus: Plätze 2 und 3 belegt; Ringkugel 14 Felder vor dem Start; die 9 käme danach auf Platz 1 und ließe eine Lücke
    const s = scenario(
      { players: 4 },
      {
        pegs: { [peg(2, 0)]: { t: 'fin', s: 1 }, [peg(2, 1)]: { t: 'fin', s: 2 }, [peg(2, 2)]: ring(18) },
        hands: [['A', '3', '7'], ['A'], ['5', '7', 'K', 'K', '7', '9'], ['A']],
        current: 2,
      },
    );
    s.given = [{ from: 0, to: 2, card: '9' }];
    const a = chooseAction(s, 2, 'expert', makeRand(1));
    expect(a.card).toBe('7');
    const after = applyAction(s, a);
    const slots = after.pegs.filter((p) => p.color === 2 && p.pos.t === 'fin').map((p) => (p.pos as { s: number }).s).sort();
    expect(slots).toEqual([2, 3]);
  });

  it('Experte rückt mit der 7 im Haus auf und fährt die Ringkugel ein, statt drei offene Schritte zu hinterlassen', () => {
    // Haus: Plätze 1 und 2 belegt, Platz 3 frei; Kugel 4 Felder vor dem Haus. 7 = 5 ins Haus (Platz 0) + 1 + 1 zum Aufrücken
    const s = scenario(
      { players: 4 },
      {
        pegs: { [peg(2, 0)]: fin(2), [peg(2, 1)]: fin(1), [peg(2, 2)]: ring(36), [peg(2, 3)]: ring(32 + 60) },
        hands: [['A'], ['A'], ['7'], ['A']],
        current: 2,
      },
    );
    const a = chooseAction(s, 2, 'expert', makeRand(1));
    const after = applyAction(s, a);
    const slots = after.pegs.filter((p) => p.color === 2 && p.pos.t === 'fin').map((p) => (p.pos as { s: number }).s).sort();
    expect(slots).toEqual([0, 2, 3]);
  });

  it('Experte kommt mit dem Ass heraus, statt es im Haus zu verbrauchen und die Restkarten abzuwerfen', () => {
    // Grün: Plätze 2 und 3 belegt, Kugel auf Platz 0, letzte Kugel im Heim; Rest 3 und 10 wären ohne Ringkugel unspielbar
    const s = scenario(
      { players: 4 },
      {
        pegs: {
          [peg(2, 0)]: fin(3), [peg(2, 1)]: fin(2), [peg(2, 2)]: fin(0),
          [peg(0, 0)]: fin(3), [peg(0, 1)]: fin(2), [peg(0, 2)]: fin(1), [peg(0, 3)]: ring(30),
        },
        hands: [['9', '4'], ['J', '7'], ['A', '3', '10'], ['K', '7']],
        current: 2,
      },
    );
    const a = chooseAction(s, 2, 'expert', makeRand(1));
    expect(a.moves).toEqual([{ t: 'start', peg: peg(2, 3) }]);
  });

  describe('Fertiger Partner spielt meine Kugeln mit (Log Zug 118)', () => {
    // Rot (0) ist fertig und spielt Gelbs (2) Kugeln; Gelb hat zwei Kugeln im Haus, eine auf dem Ring (+61) und eine im Heim
    const setup = (hands: Card[][]) =>
      scenario(
        { players: 4 },
        {
          pegs: {
            [peg(0, 0)]: fin(3), [peg(0, 1)]: fin(2), [peg(0, 2)]: fin(1), [peg(0, 3)]: fin(0),
            [peg(1, 0)]: fin(3), [peg(1, 1)]: fin(2), [peg(1, 2)]: fin(1),
            [peg(2, 0)]: fin(2), [peg(2, 1)]: ring(29), [peg(2, 2)]: fin(0),
            [peg(3, 0)]: fin(3), [peg(3, 1)]: ring(11),
          },
          hands,
          current: 2,
        },
      );

    it('Tausch: Gelb behält die 7, mit der er Kugeln ins Haus bringt', () => {
      const s = setup([['6', '3', 'JOKER', '9', '9'], ['J', 'Q', 'J', '10', 'J'], ['6', 'J', '6', '3', '7'], ['2', 'A', 'Q', 'K', '3']]);
      expect(chooseExchange(s, 2, 'expert', makeRand(1)).card).not.toBe('7');
    });
    it('Der letzte Starter holt die Heimkugel heraus, statt im Haus einen Schritt zu machen', () => {
      const s = setup([['6', '3', '9', '9', '7'], ['Q', 'J', '10', 'J', 'K'], ['6', 'J', '6', '3', 'JOKER'], ['2', 'A', 'Q', '3', 'J']]);
      s.given = [{ from: 0, to: 2, card: 'JOKER' }, { from: 2, to: 0, card: '7' }];
      const a = chooseAction(s, 2, 'expert', makeRand(1));
      expect(a.moves).toEqual([{ t: 'start', peg: peg(2, 3) }]);
    });
  });

  describe('Sperre des Partners durch die eigene Startkugel', () => {
    // Grün (Spieler 2, Startfeld 32) kann mit dem Ass starten oder im Zielhaus aufrücken; die einzige Ringkugel des Partners steht 7 Felder vor dem Startfeld
    const setup = (partnerCard: Card, partnerPegs: Record<number, ReturnType<typeof ring>> = {}) => {
      const s = scenario(
        { players: 4 },
        {
          pegs: { [peg(2, 0)]: fin(3), [peg(2, 1)]: fin(2), [peg(2, 2)]: fin(0), [peg(0, 0)]: ring(25), ...partnerPegs },
          hands: [[partnerCard, '9'], ['J'], ['A', '3', '10'], ['K']],
          current: 2,
        },
      );
      s.given = [{ from: 2, to: 0, card: partnerCard }];
      return s;
    };
    const starts = (s: ReturnType<typeof setup>) => chooseAction(s, 2, { ...LEVEL_PARAMS.expert, lookahead: undefined }, makeRand(1)).moves.some((m) => m.t === 'start');

    it('Ohne Entlastung kommt der Bot nicht heraus und sperrt den Partner nicht', () => {
      expect(starts(setup('9'))).toBe(false);
    });
    it('Mit der bekannten 4 des Partners kommt er heraus', () => {
      expect(starts(setup('4'))).toBe(true);
    });
    it('Mit dem bekannten Buben des Partners und tauschbaren Kugeln kommt er heraus', () => {
      expect(starts(setup('J', { [peg(1, 0)]: ring(40) }))).toBe(true);
    });
    it('Mit einer anderen beweglichen Kugel des Partners kommt er heraus', () => {
      expect(starts(setup('9', { [peg(0, 1)]: ring(50) }))).toBe(true);
    });
  });

  it('Gelb räumt seine Sperre nicht nur, damit der Bube des Partners tauschen kann (Zug 140)', () => {
    // Rot ist fertig und spielt mit dem bekannten Buben für Gelb; Kugel 11 steht als Sperre auf f32, Blau läuft von f22 und f27 darauf zu
    const s = scenario(
      { players: 4 },
      {
        pegs: {
          [peg(0, 0)]: fin(2), [peg(0, 1)]: fin(3), [peg(0, 2)]: fin(0), [peg(0, 3)]: fin(1),
          [peg(1, 0)]: ring(27), [peg(1, 1)]: ring(15), [peg(1, 2)]: fin(3), [peg(1, 3)]: ring(22),
          [peg(2, 0)]: fin(0), [peg(2, 1)]: fin(2), [peg(2, 2)]: ring(48), [peg(2, 3)]: ring(32),
          [peg(3, 0)]: fin(3), [peg(3, 1)]: fin(2), [peg(3, 2)]: fin(1), [peg(3, 3)]: fin(0),
        },
        hands: [['J'], [], ['8'], ['3']],
        current: 2,
      },
    );
    s.given = [{ from: 2, to: 0, card: 'J' }];
    const a = chooseAction(s, 2, 'expert', makeRand(1));
    expect(a.moves).toEqual([{ t: 'move', peg: peg(2, 2), steps: 8 }]);
  });

  it('Experte bereitet mit seinem Zug den Zug mit der abgegebenen Karte vor', () => {
    // Partner (Spieler 2) hält die 9 und steht 8 Felder vor dem Haus; der Bube holt ihn mit dem Tausch genau dorthin
    const s = scenario(
      { players: 4 },
      { pegs: { [peg(0, 0)]: ring(24), [peg(2, 0)]: ring(10) }, hands: [['J', '5'], ['A'], ['9', '3'], ['A']] },
    );
    expect(chooseAction(s, 0, EXPERT_1PLY, makeRand(1)).card).toBe('5');
    s.given = [{ from: 0, to: 2, card: '9' }];
    const a = chooseAction(s, 0, EXPERT_1PLY, makeRand(1));
    expect(a.card).toBe('J');
    const after = applyAction(s, a);
    expect(after.pegs.find((p) => p.id === peg(2, 0))!.pos).toEqual(ring(24));
  });

  it('Experte nutzt Tauschkarten fremder Teams nicht (nur eigene abgegebene und erhaltene)', () => {
    // Spieler 1 (Team 1/3) spielt; die Einträge 0 -> 2 gehören zum anderen Team
    const foreign: GivenCard[] = [{ from: 0, to: 2, card: '9' }];
    const own: GivenCard[] = [{ from: 3, to: 1, card: '9' }];
    const late = scenario({ players: 4 }, { pegs: { [peg(1, 0)]: ring(16) }, hands: [['A'], ['9', '8'], ['A'], ['A']], current: 1 });
    expect(chooseAction(late, 1, EXPERT_1PLY, makeRand(1)).card).toBe('9');
    expect(chooseAction({ ...late, given: foreign }, 1, EXPERT_1PLY, makeRand(1)).card).toBe('9'); // fremde 9 verzögert nichts
    expect(chooseAction({ ...late, given: own }, 1, EXPERT_1PLY, makeRand(1)).card).toBe('8'); // eigene erhaltene 9 schon

    // Vorbereiten für den Partner (Spieler 3): nur mit der eigenen abgegebenen Karte
    const prep = scenario(
      { players: 4 },
      { pegs: { [peg(1, 0)]: ring(40), [peg(3, 0)]: ring(26) }, hands: [['A'], ['J', '5'], ['A'], ['9', '3']], current: 1 },
    );
    expect(chooseAction({ ...prep, given: foreign }, 1, EXPERT_1PLY, makeRand(1)).card).toBe('5');
    expect(chooseAction({ ...prep, given: [{ from: 1, to: 3, card: '9' }] }, 1, EXPERT_1PLY, makeRand(1)).card).toBe('J');
  });

  it('Experte spielt die 7 früher, wenn sie als letzte Karte zwingend den Partner fressen würde', () => {
    // Einzige Kugel von Spieler 0 auf 10, Partner (Farbe 2) auf 25. Mit der Dame stünde sie auf 22, die verbleibende 7 müsste
    // dann über den Partner -> die 7 jetzt spielen (10 -> 17, harmlos).
    const s = scenario({ players: 4 }, { pegs: { [peg(0, 0)]: ring(10), [peg(2, 0)]: ring(25) }, hands: [['7', 'Q'], ['A'], ['A'], ['A']], current: 0 });
    const a = chooseAction(s, 0, EXPERT_1PLY, makeRand(1));
    expect(a.card).toBe('7');
    const after = applyAction(s, a);
    expect(after.pegs.find((p) => p.id === peg(2, 0))!.pos).toEqual(ring(25));
    // Ist die 7 jetzt nicht harmlos spielbar (Partner direkt in Reichweite), bleibt die normale Bewertung
    const near = scenario({ players: 4 }, { pegs: { [peg(0, 0)]: ring(10), [peg(2, 0)]: ring(14) }, hands: [['7', 'Q'], ['A'], ['A'], ['A']], current: 0 });
    expect(chooseAction(near, 0, EXPERT_1PLY, makeRand(1)).card).toBe('Q');
  });

  it('Experte-Team schlägt Anfänger-Team deutlich', () => {
    let expertWins = 0;
    const games = 16;
    for (let g = 0; g < games; g++) {
      // Spieler 0 und 2 (ein Team) = Experte, 1 und 3 = Anfänger; Startspieler wechselt mit dem Seed
      const winners = playGame({ players: 4 }, ['expert', 'beginner', 'expert', 'beginner'], 100 + g);
      if (winners.includes(0)) expertWins++;
    }
    expect(expertWins).toBeGreaterThanOrEqual(13);
  });

  it('Stufen sind in der Stärke geordnet (Experte gegen Mittel im Einzelspiel)', () => {
    let expertWins = 0;
    const games = 36;
    for (let g = 0; g < games; g++) {
      const winners = playGame({ players: 3 }, ['expert', 'intermediate', 'beginner'], 200 + g);
      if (winners.includes(0)) expertWins++;
    }
    expect(expertWins).toBeGreaterThanOrEqual(16); // Zufallsniveau wäre 12 von 36
  });
});

describe('Zielhaus aufräumen', () => {
  it('Die 7 rückt im Haus so weit wie möglich auf, bevor der Rest auf den Ring geht', () => {
    const s = scenario(
      { players: 4 },
      { pegs: { [peg(0, 0)]: fin(0), [peg(0, 1)]: fin(1), [peg(0, 2)]: fin(3), [peg(0, 3)]: { t: 'ring', f: 0 } }, hands: [['7'], ['2'], ['2'], ['2']] },
    );
    const inHouse = new Set([peg(0, 0), peg(0, 1), peg(0, 2)]);
    for (const level of [EXPERT_1PLY, LEVEL_PARAMS.expert]) {
      const play = chooseAction(s, 0, level, makeRand(7));
      const houseSteps = play.moves.reduce((n, m) => (m.t === 'move' && inHouse.has(m.peg) ? n + m.steps : n), 0);
      expect(houseSteps).toBe(2);
    }
  });
});

describe('Am Haus vorbei', () => {
  const layout = layoutFor({ players: 4 });
  const pegsOf = (pos: Record<number, ReturnType<typeof ring>>) => scenario({ players: 4 }, { pegs: pos }).pegs;

  it('Eine am Haus vorbeigezogene Kugel verliert ihren Fortschritt in der Bewertung', () => {
    const before = pegsOf({ [peg(2, 0)]: ring(28) }); // 4 Felder vor dem Startfeld 32
    const passed = pegsOf({ [peg(2, 0)]: { t: 'ring', f: 38, lap: true } }); // 10 Felder gezogen, am Haus vorbei
    expect(evaluate(passed, layout, 2, 0)).toBeLessThan(evaluate(before, layout, 2, 0) - 150);
  });

  it('Kugel genau auf dem Startfeld mit vollendeter Runde behält den vollen Wert', () => {
    const atStart = pegsOf({ [peg(2, 0)]: { t: 'ring', f: 32, lap: true } });
    const nearby = pegsOf({ [peg(2, 0)]: ring(28) });
    expect(evaluate(atStart, layout, 2, 0)).toBeGreaterThan(evaluate(nearby, layout, 2, 0));
  });

  it('Experte zieht lieber die andere Kugel, als die Kugel vor dem Haus vorbeizuziehen', () => {
    const s = scenario(
      { players: 4 },
      {
        pegs: {
          [peg(2, 0)]: ring(28),
          [peg(2, 1)]: ring(40),
          [peg(2, 2)]: fin(0),
          [peg(2, 3)]: fin(1),
        },
        hands: [[], [], ['10'], []],
        current: 2,
      },
    );
    const a = chooseAction(s, 2, 'expert', makeRand(1));
    expect(a.moves).toEqual([{ t: 'move', peg: peg(2, 1), steps: 10 }]);
  });
});

describe('Sofortiger Sieg', () => {
  it('Experte spielt den Siegzug, auch wenn andere Terme einen anderen Zug bevorzugen', () => {
    // Team Rot/Gelb: Rot fertig, Gelb hat 3 Kugeln im Haus und die letzte 6 Felder vor dem Startfeld; die 7 gewinnt
    const s = scenario(
      { players: 4 },
      {
        pegs: {
          [peg(0, 0)]: fin(0), [peg(0, 1)]: fin(1), [peg(0, 2)]: fin(2), [peg(0, 3)]: fin(3),
          [peg(2, 0)]: fin(3), [peg(2, 1)]: fin(2), [peg(2, 2)]: fin(1), [peg(2, 3)]: ring(26),
        },
        hands: [['2'], ['A'], ['4', '7', '6'], ['A']],
        current: 2,
      },
    );
    for (let seed = 1; seed <= 5; seed++) {
      const a = chooseAction(s, 2, 'expert', makeRand(seed));
      expect(a.card).toBe('7');
      expect(applyAction(s, a).winners).toEqual([0, 2]);
    }
  });
});

describe('Eigener Abwurf nach dem Einzug', () => {
  it('Experte bringt die letzte Kugel auf dem Ring mit der Dame ins Haus, statt sie auf das Startfeld zu ziehen', () => {
    // Stellung aus einem Spiellog: Gelb hat Haus2/3 belegt, #9 steht 10 Felder vor dem Startfeld, #8 ist im Heim.
    // Dame -> Haus1; die Resthand wäre danach tot (ohnehin nicht spielbar), die 10 liesse nur noch 1 oder 2 ins Haus.
    const s = scenario(
      { players: 4 },
      {
        pegs: {
          [peg(0, 0)]: fin(3), [peg(0, 1)]: fin(2), [peg(0, 2)]: fin(1), [peg(0, 3)]: fin(0),
          [peg(2, 2)]: fin(3), [peg(2, 3)]: fin(2), [peg(2, 1)]: ring(22),
          [peg(1, 0)]: fin(3), [peg(1, 1)]: fin(1), [peg(1, 2)]: fin(2), [peg(1, 3)]: ring(5),
          [peg(3, 0)]: fin(3), [peg(3, 1)]: fin(2), [peg(3, 2)]: ring(51),
        },
        hands: [['3', 'A', '4', '6', '4', '10'], ['J', '10', '5', '2', 'A'], ['5', '3', '4', '8', '10', 'Q'], ['8', '2', '8', 'K', '3', 'A']],
        current: 2,
      },
    );
    // Die Vorausschau würfelt: über 20 Seeds muss die Dame klar überwiegen (vorher 0 von 20)
    let queens = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const a = chooseAction(s, 2, 'expert', makeRand(seed));
      if (a.card === 'Q' && !(a.moves[0] as { pass?: boolean }).pass) queens++;
    }
    expect(queens).toBeGreaterThanOrEqual(14);
  });
});

describe('Kartentausch: Hauskarte behalten', () => {
  // Gelb (Spieler 2): Kugel auf +57 (Feld 25 bei Startfeld 32) braucht genau 8 Felder bis Haus 0. Rot ist fertig und spielt für Gelb mit.
  const rotFertig = { [peg(0, 0)]: fin(0), [peg(0, 1)]: fin(1), [peg(0, 2)]: fin(2), [peg(0, 3)]: fin(3) };

  it('Gibt die Karte nicht ab, mit der er sofort gewinnt (Log-Fall)', () => {
    const s = scenario(
      { players: 4 },
      { pegs: { ...rotFertig, [peg(2, 0)]: ring(25), [peg(2, 1)]: fin(3), [peg(2, 2)]: fin(1), [peg(2, 3)]: fin(2) }, hands: [['10', '9'], ['A', '5'], ['5', '8'], ['J', 'JOKER']], current: 2 },
    );
    expect(chooseExchange(s, 2, 'expert', makeRand(1)).card).toBe('5');
    // der Gewinnzug existiert wirklich
    const t = { ...s, hands: s.hands.map((h, q) => (q === 2 ? ['8' as Card] : h)) };
    expect(legalPlays(t, 2).some((p) => p.moves.some((m) => m.t === 'move' && m.peg === peg(2, 0) && m.steps === 8))).toBe(true);
  });

  it('Gibt auch eine Karte nicht ab, mit der er nur sicher ins Haus kommt (kein Sieg)', () => {
    const s = scenario(
      { players: 4 },
      { pegs: { ...rotFertig, [peg(2, 0)]: ring(25), [peg(2, 1)]: fin(3), [peg(2, 2)]: fin(2), [peg(2, 3)]: ring(40) }, hands: [['10', '9'], ['A', '5'], ['5', '8'], ['J', 'JOKER']], current: 2 },
    );
    expect(chooseExchange(s, 2, 'expert', makeRand(1)).card).toBe('5');
  });

  it('Sind alle Karten Hauskarten (ohne Sieg), gibt er trotzdem eine ab', () => {
    // 8 -> Haus 0, 9 -> Haus 1: beide kommen ins Haus, aber die vierte Kugel steht noch draußen
    const s = scenario(
      { players: 4 },
      { pegs: { ...rotFertig, [peg(2, 0)]: ring(25), [peg(2, 1)]: fin(3), [peg(2, 2)]: fin(2), [peg(2, 3)]: ring(40) }, hands: [['10', '7'], ['A', '5'], ['8', '9'], ['J', 'JOKER']], current: 2 },
    );
    expect(['8', '9']).toContain(chooseExchange(s, 2, 'expert', makeRand(1)).card);
  });

  it('Mit Gewinnkarte und Hauskarte behält er die Gewinnkarte', () => {
    // 8 gewinnt (Haus 0); 5 allein käme nicht ins Haus, 9 würde auf die besetzte Haus 1 laufen
    const s = scenario(
      { players: 4 },
      { pegs: { ...rotFertig, [peg(2, 0)]: ring(25), [peg(2, 1)]: fin(3), [peg(2, 2)]: fin(1), [peg(2, 3)]: fin(2) }, hands: [['10', '9'], ['A', '5'], ['8', '9'], ['J', 'JOKER']], current: 2 },
    );
    expect(chooseExchange(s, 2, 'expert', makeRand(1)).card).toBe('9');
  });
});

describe('Kartentausch ohne eigenen Starter', () => {
  // Wie oben, aber Gelb hat keinen Starter auf der Hand: er kommt nur heraus, wenn ihm Rot einen gibt
  it('Rechnet mit einem möglichen Starter vom Partner und gibt die kleine Karte', () => {
    const s = scenario(
      { players: 4 },
      {
        pegs: { [peg(0, 0)]: fin(1), [peg(0, 1)]: fin(3), [peg(0, 2)]: ring(24), [peg(2, 0)]: fin(2), [peg(2, 1)]: fin(0) },
        hands: [['9', '10', 'K', 'Q'], ['A'], ['3', '6', 'Q', '10'], ['A']],
        current: 2,
      },
    );
    expect(chooseExchange(s, 2, 'expert', makeRand(1)).card).toBe('6');
  });
});

describe('Kartentausch, wenn der Partner für mich mitspielt', () => {
  // Rot (Spieler 0) ist fertig und spielt für Gelb mit; Gelb hat nur noch eine Kugel im Heim und genau einen Starter
  it('Gibt den einzigen Starter dem fertigen Partner, der für ihn herauskommt', () => {
    const s = scenario(
      { players: 4 },
      {
        pegs: { [peg(0, 0)]: fin(3), [peg(0, 1)]: fin(0), [peg(0, 2)]: fin(2), [peg(0, 3)]: fin(1), [peg(2, 0)]: fin(3), [peg(2, 1)]: fin(2), [peg(2, 2)]: fin(1) },
        hands: [['4', '4', '4'], ['A'], ['A', '8', 'J'], ['A']],
        current: 0,
      },
    );
    expect(chooseExchange(s, 2, 'expert', makeRand(1)).card).toBe('A');
  });
});

describe('Sprungfeld des Partners', () => {
  // Log-Fall: Rot (Partner) steht auf f2, mit einer 4 springt er rückwärts auf f62 und fast ins Haus. Die 9 setzt Gelb genau dorthin.
  it('Setzt die eigene Kugel nicht auf das Feld, auf das der Partner mit der 4 springen würde', () => {
    const s = scenario(
      { players: 4 },
      {
        pegs: {
          [peg(0, 0)]: ring(2),
          [peg(1, 0)]: fin(3), [peg(1, 1)]: fin(2), [peg(1, 2)]: ring(start(1)), [peg(1, 3)]: fin(0),
          [peg(2, 0)]: fin(3), [peg(2, 1)]: ring(53),
          [peg(3, 0)]: fin(3), [peg(3, 1)]: fin(2), [peg(3, 2)]: ring(48), [peg(3, 3)]: ring(40),
        },
        hands: [['6', '10', '4'], ['Q', 'J', 'Q'], ['9', '7', '8', '5'], ['3', '3', '2', '6']],
        current: 2,
      },
    );
    const a = chooseAction(s, 2, 'expert', makeRand(1));
    expect(a.card).not.toBe('9');
  });
});

describe('Sperre vor dem Partner-Startfeld', () => {
  it('Experte spielt vor der Sperre keine Dame, wenn danach 9, 3, 10, 10 verfallen (Spiellog, Zug 17)', () => {
    // Blaus einzige Ringkugel steht auf Feld 34, Grün hält das (von Blau getauschte) A und setzt auf Feld 48 eine Sperre.
    // Die Dame führt bis Feld 46: alle vier Restkarten wären dahinter unspielbar und würden abgeworfen. 9 (oder 3/10) behält einen zweiten Zug.
    const cfg: GameConfig = { players: 4, eightPegs: false, rules: {} };
    let s = createGame(cfg, 829808849);
    for (const a of [{"t":"exchange","player":1,"card":"JOKER"},{"t":"exchange","player":2,"card":"J"},{"t":"exchange","player":3,"card":"JOKER"},{"t":"exchange","player":0,"card":"J","suit":2},{"t":"play","player":3,"card":"A","moves":[{"t":"start","peg":12}]},{"t":"play","player":1,"card":"K","moves":[{"t":"start","peg":4}]},{"t":"play","player":3,"card":"JOKER","moves":[{"t":"move","peg":12,"steps":-4}],"as":"4"},{"t":"play","player":1,"card":"JOKER","moves":[{"t":"move","peg":4,"steps":-4}],"as":"4"},{"t":"play","player":3,"card":"8","moves":[{"t":"move","peg":12,"steps":8}]},{"t":"play","player":1,"card":"8","moves":[{"t":"move","peg":4,"steps":8}]},{"t":"play","player":1,"card":"JOKER","moves":[{"t":"start","peg":5}],"as":"A"},{"t":"play","player":1,"card":"Q","moves":[{"t":"move","peg":5,"steps":12}]},{"t":"play","player":1,"card":"6","moves":[{"t":"move","peg":5,"steps":6}]},{"t":"exchange","player":1,"card":"A"},{"t":"exchange","player":2,"card":"3"},{"t":"exchange","player":3,"card":"10"},{"t":"exchange","player":0,"card":"8","suit":2}] as any[]) s = applyAction(s, a);
    expect(s.current).toBe(1);
    expect(s.hands[1]!.slice().sort()).toEqual(['10', '10', '3', '9', 'Q']);
    let queens = 0;
    for (let seed = 1; seed <= 20; seed++) if (chooseAction(s, 1, 'expert', makeRand(seed)).card === 'Q') queens++;
    expect(queens).toBe(0);
  });
});

describe('Kartentausch: Starter an den Partner, wenn ich fertig bin', () => {
  // Gelb ist fertig und spielt für Rot. Rot hat nur eine Kugel im Heim (drei im Haus) und ist als Erster dran: er muss herauskommen.
  const board = {
    [peg(0, 0)]: { t: 'home' } as const, [peg(0, 1)]: fin(3), [peg(0, 2)]: fin(2), [peg(0, 3)]: fin(1),
    [peg(2, 0)]: fin(0), [peg(2, 1)]: fin(1), [peg(2, 2)]: fin(2), [peg(2, 3)]: fin(3),
    [peg(1, 0)]: ring(20), [peg(3, 0)]: ring(40),
  };
  const hands = (gelb: Card[]): Card[][] => [['5', '6', '8', '9', '10'], ['2', '3', '4', '5', '6'], gelb, ['7', '8', '9', '10', 'Q']];

  it('Gelb gibt das einzige A an Rot, der zuerst am Zug ist', () => {
    for (const gelb of [['A', '7', '9', 'Q', '3'], ['A', '5', '8', '10', '2'], ['A', '4', 'J', '6', '2']] as Card[][]) {
      const s = scenario({ players: 4 }, { pegs: board, hands: hands(gelb), current: 0 });
      expect(chooseExchange(s, 2, 'expert', makeRand(1)).card).toBe('A');
    }
  });

  it('Spielt Gelb vor Rot, behält er den Starter weiter selbst (er startet Rots Kugel)', () => {
    const s = scenario({ players: 4 }, { pegs: board, hands: hands(['A', '7', '9', 'Q', '3']), current: 1 });
    expect(chooseExchange(s, 2, 'expert', makeRand(1)).card).not.toBe('A');
  });
});
