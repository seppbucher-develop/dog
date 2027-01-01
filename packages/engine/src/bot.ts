import { controlledColors, FINISH_SLOTS, isBlocker, layoutFor, mod, progress, startField, type Layout } from './board';
import { legalPlays, pegsAfterPlay } from './moves';
import { applyAction } from './game';
import { nextRandom } from './rng';
import type { Action, Card, GameState, Peg, Play } from './types';

export type BotLevel = 'beginner' | 'intermediate' | 'advanced' | 'expert';
export const BOT_LEVELS: BotLevel[] = ['beginner', 'intermediate', 'advanced', 'expert'];
export const BOT_LEVEL_LABELS: Record<BotLevel, string> = {
  beginner: 'Anfänger',
  intermediate: 'Mittel',
  advanced: 'Fortgeschritten',
  expert: 'Experte',
};

export interface LevelParams {
  /** Vorausschau: Gegner erkennen Zwei-Karten-Gewinne (Standard: an; false = alte einfache Gegnerstrategie, für Stärkevergleiche) */
  winAware?: boolean;
  /** Zufälliger legaler Zug */
  random: boolean;
  /** Zufallsrauschen auf die Bewertung (größer = ungenauer) */
  noise: number;
  /** Gewicht der Gefahr, geschlagen zu werden */
  threat: number;
  /** Gewicht der Kosten für "verbrauchte" wertvolle Karten */
  cardCost: number;
  /** Teamspiel: Kartentausch gezielt für den Partner und Wissen über dessen bekannte Karte nutzen */
  teamwork: boolean;
  /** Gewicht gegnerischer Kugeln in der Bewertung (Abzug des Gegnerfortschritts) */
  enemy?: number;
  /** Bonus für gewonnene Karte (Zug 2 stiehlt eine Karte) */
  steal?: number;
  /** Teamspiel: zusätzlicher Abzug für jede eigene oder Partnerkugel, die der Zug heimschickt (über ihren Wertverlust hinaus) */
  friendlyFire?: number;
  /** Schnelle Zugaufzählung (7 nicht aufteilen), nur für simulierte Züge in der Vorausschau */
  fast?: boolean;
  /** Vorausschau über Stichproben möglicher Gegnerhände (k Kandidaten, je `samples` Stichproben, Anteil `weight`) */
  lookahead?: { k: number; samples: number; weight: number };
  /** Gewicht des Schlagrisikos aus Kartenzählung (ersetzt `threat`, wenn > 0) */
  risk?: number;
  /** Gewicht der Startfeld-Sperre: Bonus je gegnerische Kugel, die auf meine Sperre zuläuft, Abzug je Kugel von mir/Partner, die sie aufhält */
  block?: number;
  /** Teamspiel: Gewicht erzwungener Handabwürfe: Bonus je Karte, die ein Gegner mangels legalem Zug abwerfen muss, Abzug beim Partner (Wahrscheinlichkeit aus Kartenzählung) */
  forceDump?: number;
  /** Teamspiel, Kartentausch: Zusatzwert für eine Karte, die der Partner auf dem Brett spielen kann, wenn er sonst seine Hand abwerfen müsste (Gewicht je Karte) */
  giftPlayable?: number;
  /** Teamspiel, Kartentausch: Gewicht des Schlag- und Tauschgewinns, den der Partner mit der Karte gegen gegnerische Kugeln erzielen könnte (je Wertpunkt) */
  giftTactic?: number;
  /** Teamspiel, Kartentausch: eigene Sperre auf dem Startfeld mitrechnen (mit eigenem oder vom Partner erwartetem Starter) und unspielbare Karten abwerten; false = altes Verhalten */
  giftBlock?: boolean;
  /** Teamspiel, Kartentausch: Anteil von `giftPlayable`, der für eine vom Partner unspielbare Nichtstarter-Karte abgezogen wird (Standard UNPLAYABLE_GIFT; nur mit giftBlock) */
  giftUnplayable?: number;
  /** Teamspiel, Kartentausch: den einzigen eigenen Starter auch dann behalten, wenn der Partner sonst seine ganze Hand abwerfen müsste (sonst wirft stattdessen man selbst ab) */
  keepLastStarter?: boolean;
  /** Gewicht der Hausprüfung beim Rückwärtsziehen über das Startfeld: Der Sprung zählt nur, soweit die Kugel danach ins Haus kommt */
  wrapFinish?: number;
  /** Teamspiel: Abzug für eine Teamkugel vor dem Startfeld eines Spielers mit Heimkugeln, der sie sperren könnte (je Wahrscheinlichkeit) */
  blockade?: number;
  /** Teamspiel: Abzug für eine eigene Kugel auf dem Startfeld des Partners, solange dieser Heimkugeln hat (sie kann nicht herauskommen, bis die Kugel weiterzieht) */
  partnerStart?: number;
  /** Teamspiel: Abzug, wenn die Kugel das Feld besetzt, auf das der Partner mit einer 4 rückwärts über sein Startfeld springen würde (Gewicht je Wertpunkt des Sprungs, mit Wahrscheinlichkeit einer 4) */
  partnerWrap?: number;
  /** Abzug je Lücke im Zielhaus (Standard HOUSE_GAP_PENALTY) */
  gap?: number;
  /** Kleiner Abzug für einen Rückwärtszug (4), der weder schlägt noch ins Haus führt: bei fast gleichen Zügen soll nicht der Zufall zurückgehen */
  retreat?: number;
  /** Abzug, wenn der letzte Starter (A, K, Joker) für einen Zug ohne Start verbraucht wird, obwohl ein Start einer Heimkugel möglich wäre */
  keepStarter?: number;
  /** Teamspiel: Wert der eigenen Sperre gegen den Tauschgewinn des bekannten Partnerbuben (je Sperrpunkt; Standard `BLOCK_GIVEUP`, 0 = aus) */
  blockGiveup?: number;
}

export const LEVEL_PARAMS: Record<BotLevel, LevelParams> = {
  beginner: { random: true, noise: 0, threat: 0, cardCost: 0, teamwork: false },
  intermediate: { random: false, noise: 90, threat: 0, cardCost: 0, teamwork: false },
  advanced: { random: false, noise: 25, threat: 0.12, cardCost: 0.5, teamwork: false },
  expert: { random: false, noise: 0, threat: 0.2, cardCost: 1, teamwork: true, risk: 1.5, steal: 60, friendlyFire: 500, lookahead: { k: 4, samples: 16, weight: 0.6 }, forceDump: 60, giftPlayable: 50, giftTactic: 0.3, keepLastStarter: true, giftBlock: true, wrapFinish: 1, blockade: 150, partnerStart: 150, partnerWrap: 1, retreat: 20, keepStarter: 80 },
};

/** Zufallsquelle für Bots aus einem Seed (deterministisch, unabhängig vom Spielzustand). */
export function makeRand(seed: number): () => number {
  let s = seed;
  return () => {
    const [v, next] = nextRandom(s);
    s = next;
    return v;
  };
}

/** Wert einer einzelnen Kugel: Heim 0, Ring 100..400 nach Fortschritt, Zielhaus 600+. */
function pegValue(layout: Layout, peg: Peg): number {
  if (peg.pos.t === 'home') return 0;
  if (peg.pos.t === 'fin') return 600 + 30 * peg.pos.s;
  return 100 + (300 * effectiveProgress(layout, peg)) / layout.ringSize;
}

/**
 * Fortschritt für die Bewertung. Eine Kugel mit `lap`, die nicht auf dem Startfeld steht (am Haus vorbeigezogen oder rückwärts
 * zurückgegangen), hat die Einfahrt noch vor sich: sie zählt nur mit der Strecke, die sie seit dem Startfeld zurückgelegt hat.
 */
function effectiveProgress(layout: Layout, peg: Peg): number {
  if (peg.pos.t === 'ring' && peg.pos.lap) {
    const toStart = mod(startField(peg.color) - peg.pos.f, layout.ringSize);
    return layout.ringSize - toStart;
  }
  return progress(layout, peg);
}

function teamColors(layout: Layout, player: number): number[] {
  return layout.teamList[layout.teamOf[player]!]!.flatMap((q) => layout.colorsOf[q]!);
}

/** Kartenzählung: was die Gegner noch halten können (alles, was weder abgeworfen noch auf meiner Hand ist). */
export interface RiskModel {
  unseen: Map<Card, number>;
  total: number;
  hands: number[];
  ownerOf: number[];
  weight: number;
}

/** Karten, mit denen eine Kugel `d` Felder hinter einer gegnerischen Kugel erreicht (schlägt) werden kann. */
function reachCards(d: number, ringSize: number): Card[] {
  const out: Card[] = ['JOKER'];
  if (d >= 1 && d <= 7) out.push('7');
  if (d === 1 || d === 11) out.push('A');
  if (d >= 2 && d <= 6 && d !== 7) out.push(String(d) as Card);
  if (d >= 8 && d <= 10) out.push(String(d) as Card);
  if (d === 12) out.push('Q');
  if (d === 13) out.push('K');
  if (d === ringSize - 4) out.push('4'); // 4 rückwärts
  return out;
}

export function buildRisk(state: GameState, layout: Layout, player: number, weight: number): RiskModel {
  const unseen = new Map<Card, number>();
  const ranks: Card[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  for (const r of ranks) unseen.set(r, 8);
  unseen.set('JOKER', 6);
  const dec = (c: Card) => unseen.set(c, Math.max(0, unseen.get(c)! - 1));
  state.discard.forEach(dec);
  state.hands[player]!.forEach(dec);
  let total = 0;
  unseen.forEach((n) => (total += n));
  const ownerOf: number[] = [];
  layout.colorsOf.forEach((cs, q) => cs.forEach((c) => (ownerOf[c] = q)));
  return { unseen, total: Math.max(1, total), hands: state.hands.map((h) => h.length), ownerOf, weight };
}

/** Wahrscheinlichkeit, dass die Kugel `mine` im nächsten Gegnerzug geschlagen wird. */
function captureProb(pegs: Peg[], layout: Layout, mine: Peg, friendly: number[], risk: RiskModel): number {
  if (mine.pos.t !== 'ring' || mine.pos.f === mine.color * 16) return 0;
  let safe = 1;
  const hit = (cards: Card[], q: number) => {
    const h = risk.hands[q]!;
    if (h === 0) return;
    let n = 0;
    for (const c of new Set(cards)) n += risk.unseen.get(c) ?? 0;
    safe *= Math.pow(1 - Math.min(1, n / risk.total), h);
  };
  for (const o of pegs) {
    if (friendly.includes(o.color)) continue;
    const q = risk.ownerOf[o.color]!;
    if (o.pos.t === 'ring') hit(reachCards(mod(mine.pos.f - o.pos.f, layout.ringSize), layout.ringSize), q);
    else if (o.pos.t === 'home' && o.color * 16 === mine.pos.f) hit(['A', 'K', 'JOKER'], q);
  }
  return 1 - safe;
}

/** Gewicht einer Kugel `d` Felder hinter einer Sperre: nah = voll, weiter weg abgeschwächt, 0 wenn sie die Sperre nie passiert. */
function blockReach(layout: Layout, o: Peg, target: number): number {
  if (o.pos.t !== 'ring' || o.pos.lap) return 0;
  const d = mod(target - o.pos.f, layout.ringSize);
  if (d === 0 || d >= layout.ringSize - progress(layout, o)) return 0; // die Sperre liegt nicht mehr auf ihrem Weg
  return d <= 13 ? 1 : d <= 26 ? 0.3 : 0;
}

/**
 * Sperre: eine frisch herausgekommene Kugel auf dem eigenen Startfeld darf nicht übersprungen werden. Das hält gegnerische
 * Kugeln auf (Bonus), blockiert aber ebenso eigene und Partnerkugeln, die dahinter laufen (Abzug).
 */
function blockTerm(pegs: Peg[], layout: Layout, friendly: number[]): number {
  let score = 0;
  for (const b of pegs) {
    if (!friendly.includes(b.color) || !isBlocker(b) || b.pos.t !== 'ring') continue;
    for (const o of pegs) {
      if (o.id === b.id) continue;
      const w = blockReach(layout, o, b.pos.f);
      if (w > 0) score += friendly.includes(o.color) ? -w : w;
    }
  }
  return score;
}

const RANKS_ALL: Card[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

/** Welche Karten Spieler `q` in der Stellung `pegs` überhaupt spielen könnte (Joker, wenn irgendein Rang geht). */
function playableCards(state: GameState, q: number, pegs: Peg[]): Map<Card, boolean> {
  const out = new Map<Card, boolean>();
  const base: GameState = { ...state, pegs };
  let any = false;
  for (const r of RANKS_ALL) {
    const ok = legalPlays({ ...base, hands: state.hands.map((h, i) => (i === q ? [r] : h)) }, q, true).length > 0;
    out.set(r, ok);
    any ||= ok;
  }
  out.set('JOKER', any);
  return out;
}

/**
 * Erwartete Kosten (in Karten) für das Team von `player`, wenn die Gegner mangels legalem Zug ihre Hand abwerfen müssen,
 * minus die der Partner: Summe über Spieler q von (Handgröße × Wahrscheinlichkeit, dass keine ihrer Karten spielbar ist).
 * Die Karten kommen aus der Kartenzählung; die beim Tausch an den Partner gegebene Karte ist bekannt.
 */
function dumpBalance(
  state: GameState,
  layout: Layout,
  player: number,
  pegs: Peg[],
  unseen: RiskModel,
  heldBy?: { partner: number; card: Card },
): number {
  let score = 0;
  for (let q = 0; q < state.config.players; q++) {
    const h = state.hands[q]!.length;
    if (q === player || h === 0) continue;
    const play = playableCards(state, q, pegs);
    const known = heldBy && heldBy.partner === q ? heldBy.card : undefined;
    let dead = 0;
    unseen.unseen.forEach((n, c) => {
      if (!play.get(c)) dead += n;
    });
    const u = Math.min(1, dead / unseen.total);
    const p = known !== undefined ? (play.get(known) ? 0 : 1) * Math.pow(u, h - 1) : Math.pow(u, h);
    score += (layout.teamOf[q] === layout.teamOf[player] ? -1 : 1) * h * p;
  }
  return score;
}

/**
 * Abzug je Lücke im Zielhaus: freie Plätze hinter einer Kugel, hinter denen noch eine weitere Kugel steht. Eine Kugel kommt nur ins Haus, wenn alle Plätze bis zu ihrem
 * Ziel frei sind – Kugeln, die nicht ganz nach hinten aufgerückt sind, versperren also den Einstieg der übrigen. Jeder Schritt im
 * Haus, der eine Lücke schließt, ist damit mehr wert als ein Schritt auf dem Ring (zusätzlich zu den 30 Punkten je Platz).
 */
const HOUSE_GAP_PENALTY = 120;

function finishGaps(pegs: Peg[], p: Peg): number {
  if (p.pos.t !== 'fin') return 0;
  const taken = (s: number) => pegs.some((q) => q.color === p.color && q.pos.t === 'fin' && q.pos.s === s);
  let gaps = 0;
  for (let s = p.pos.s + 1; s < FINISH_SLOTS; s++) {
    // nur echte Lücken: freie Plätze, hinter denen noch eine Kugel steht (ein freies Ende ist keine Lücke)
    if (!taken(s) && Array.from({ length: FINISH_SLOTS - s - 1 }, (_, i) => s + 1 + i).some(taken)) gaps++;
  }
  return gaps;
}

/**
 * Abzug je freiem Platz am hinteren Ende des Zielhauses, den eine Hauskugel noch aufrücken muss (Plätze 0..2 belegt, Platz 3 frei: drei Schritte offen).
 * Ohne ihn wäre der halb aufgeräumte Zustand (Lücke, aber nur ein Schritt offen) schlechter als der unaufgeräumte, und die 7 räumte nicht auf.
 */
const HOUSE_END_PENALTY = 30;

function finishEndSteps(pegs: Peg[], p: Peg): number {
  if (p.pos.t !== 'fin') return 0;
  const taken = (s: number) => pegs.some((q) => q.color === p.color && q.pos.t === 'fin' && q.pos.s === s);
  let n = 0;
  for (let s = FINISH_SLOTS - 1; s > p.pos.s && !taken(s); s--) n++;
  return n;
}

/** Bewertung einer Stellung aus Sicht des Spielers (höher = besser). */
export function evaluate(pegs: Peg[], layout: Layout, player: number, threatWeight: number, enemyWeight = 0.5, risk?: RiskModel, blockWeight = 0, gapPenalty = HOUSE_GAP_PENALTY): number {
  const friendly = teamColors(layout, player);
  let score = blockWeight > 0 ? blockWeight * blockTerm(pegs, layout, friendly) : 0;
  for (const p of pegs) {
    const v = pegValue(layout, p);
    if (friendly.includes(p.color)) {
      score += v - gapPenalty * finishGaps(pegs, p) - HOUSE_END_PENALTY * finishEndSteps(pegs, p);
      if (risk && p.pos.t === 'ring' && v > 0) score -= risk.weight * v * captureProb(pegs, layout, p, friendly, risk);
      else if (threatWeight > 0 && p.pos.t === 'ring' && v > 0) score -= threatWeight * v * Math.min(2, threatCount(pegs, layout, p, friendly));
    } else {
      score -= enemyWeight * v;
    }
  }
  return score;
}

/** Wie viele gegnerische Kugeln könnten diese Kugel in einem Zug erreichen (1..13 Felder dahinter, oder Start vom Heimfeld). */
function threatCount(pegs: Peg[], layout: Layout, mine: Peg, friendly: number[]): number {
  if (mine.pos.t !== 'ring') return 0;
  if (mine.pos.f === mine.color * 16) return 0; // eigenes Startfeld ist geschützt
  let n = 0;
  for (const o of pegs) {
    if (friendly.includes(o.color)) continue;
    if (o.pos.t === 'ring') {
      const d = mod(mine.pos.f - o.pos.f, layout.ringSize);
      if (d >= 1 && d <= 13) n++;
    } else if (o.pos.t === 'home' && o.color * 16 === mine.pos.f) {
      n++; // Gegner kann mit Ass/König/Joker herauskommen und schlägt
    }
  }
  return n;
}

const KEEP_VALUE: Record<Card, number> = {
  JOKER: 100, A: 90, K: 85, '7': 60, J: 50, Q: 40, '10': 35, '4': 30, '8': 28, '9': 26, '6': 24, '5': 22, '3': 20, '2': 18,
};

function isStarter(c: Card): boolean {
  return c === 'A' || c === 'K' || c === 'JOKER';
}

function cardCost(state: GameState, layout: Layout, player: number, play: Play): number {
  const isStart = play.moves.some((m) => m.t === 'start');
  const teamHasHome = state.pegs.some((p) => layout.colorsOf[player]!.includes(p.color) && p.pos.t === 'home');
  if (play.card === 'JOKER') return isStart ? 30 : 45;
  if (isStarter(play.card) && !isStart && teamHasHome) return play.card === 'A' ? 25 : 20;
  return 0;
}

/** Abzug, wenn die vom Partner erhaltene Karte gespielt wird: der Partner kennt sie und kann damit planen, solange sie noch auf meiner Hand ist. */
const RECEIVED_CARD_DELAY = 20;
/** Gewicht des Vorteils, den die dem Partner abgegebene (noch ungespielte) Karte nach meinem Zug hätte. */
const PARTNER_CARD_WEIGHT = 0.6;

/** Kommt durch den Zug mindestens eine Kugel neu ins Zielhaus? */
function entersHouse(before: Peg[], after: Peg[]): boolean {
  return after.some((p) => p.pos.t === 'fin' && before.find((q) => q.id === p.id)!.pos.t !== 'fin');
}

/** Wird durch den Zug mindestens eine gegnerische Kugel nach Hause geschickt? */
function capturesEnemy(before: Peg[], after: Peg[], friendly: number[]): boolean {
  return after.some((p) => !friendly.includes(p.color) && p.pos.t === 'home' && before.find((q) => q.id === p.id)!.pos.t !== 'home');
}

/** Was Bot `player` aus dem Kartentausch weiß: die Karte, die der Empfänger noch hält, und die, die er selbst erhalten hat. */
function exchangeKnowledge(state: GameState, player: number): { heldBy?: { partner: number; card: Card }; received?: Card } {
  const out: { heldBy?: { partner: number; card: Card }; received?: Card } = {};
  for (const g of state.given ?? []) {
    if (g.from === player && g.to !== player) out.heldBy = { partner: g.to, card: g.card };
    if (g.to === player && g.from !== player) out.received = g.card;
  }
  return out;
}

/**
 * Wert (je Sperrpunkt von `blockTerm`), den die eigene Sperre auf dem Startfeld gegen den Tauschgewinn der Partnerkarte hat:
 * Eine Kugel auf dem Startfeld lässt sich nicht tauschen. Wer sie für den bekannten Buben des Partners wegzieht, gibt die Sperre
 * nur auf, wenn der Tauschgewinn sie deutlich übertrifft.
 */
const BLOCK_GIVEUP = 100;

/**
 * Gewinn für das Team, wenn der Partner mit seiner bekannten Karte aus der Stellung `pegs` den besten Zug macht (>= 0).
 * Mit `before` (Stellung vor meinem Zug) wird abgezogen, was die aufgegebene Sperre gegen gegnerische Kugeln wert war.
 */
function partnerCardGain(state: GameState, layout: Layout, player: number, partner: number, card: Card, pegs: Peg[], before?: Peg[], giveup = BLOCK_GIVEUP): number {
  if (card === 'JOKER') return 0; // zu vielseitig, um ihn vorherzusagen
  const hypothetical: GameState = { ...state, pegs, hands: state.hands.map((h, q) => (q === partner ? [card] : h)) };
  const base = evaluate(pegs, layout, player, 0);
  let best = 0;
  for (const play of legalPlays(hypothetical, partner)) {
    best = Math.max(best, evaluate(pegsAfterPlay(pegs, layout, play), layout, player, 0) - base);
  }
  if (before && best > 0) {
    const friendly = teamColors(layout, player);
    best = Math.max(0, best - giveup * Math.max(0, blockTerm(before, layout, friendly) - blockTerm(pegs, layout, friendly)));
  }
  return best;
}

/**
 * Was der Partner mit der Karte `card` allein gegen die Gegner erreichen kann (>= 0): Wertverlust der gegnerischen Kugeln durch
 * Schlagen oder Tauschen (nah am Haus hoch), abzüglich dessen, was dabei Teamkugeln verlieren.
 */
function captureGain(state: GameState, layout: Layout, player: number, partner: number, card: Card): number {
  const friendly = teamColors(layout, player);
  const sum = (pegs: Peg[], mine: boolean) => pegs.reduce((a, p) => (friendly.includes(p.color) === mine ? a + pegValue(layout, p) : a), 0);
  const hypothetical: GameState = { ...state, hands: state.hands.map((h, q) => (q === partner ? [card] : h)) };
  const enemy0 = sum(state.pegs, false);
  const mine0 = sum(state.pegs, true);
  let best = 0;
  for (const play of legalPlays(hypothetical, partner, true)) {
    const after = pegsAfterPlay(state.pegs, layout, play);
    best = Math.max(best, enemy0 - sum(after, false) - Math.max(0, mine0 - sum(after, true)));
  }
  return best;
}

/** Anzahl eigener Teamkugeln, die der Zug vom Brett heimschickt. */
function friendlySent(before: Peg[], after: Peg[], layout: Layout, player: number): number {
  const friendly = teamColors(layout, player);
  let n = 0;
  for (const p of after) {
    if (p.pos.t !== 'home' || !friendly.includes(p.color)) continue;
    if (before.find((q) => q.id === p.id)!.pos.t !== 'home') n++;
  }
  return n;
}

/**
 * Teamspiel: Bleibt nach dem Zug nur die 7 auf der Hand und müsste sie in der entstehenden Stellung zwingend eine Teamkugel
 * heimschicken, so ist das Spielen der 7 vorher besser (solange sie jetzt harmlos spielbar ist: `sevenSafeNow`).
 */
function forcedSevenFire(state: GameState, layout: Layout, player: number, play: Play, after: Peg[], sevenSafeNow: boolean): boolean {
  if (!sevenSafeNow || play.card === '7') return false;
  const hand = state.hands[player]!.slice();
  hand.splice(hand.indexOf(play.card), 1);
  if (hand.length !== 1 || hand[0] !== '7') return false;
  const sim: GameState = { ...state, pegs: after, hands: state.hands.map((h, q) => (q === player ? ['7' as Card] : h)) };
  const sevens = legalPlays(sim, player);
  return sevens.length > 0 && sevens.every((sp) => friendlySent(after, pegsAfterPlay(after, layout, sp), layout, player) > 0);
}

/** Schritte, die eine Karte vorwärts ziehen kann (Bube: keine; Joker: jede Zahl). */
function forwardSteps(card: Card, layout: Layout): number[] {
  switch (card) {
    case 'JOKER': return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
    case 'A': return [1, 11];
    case 'Q': return [12];
    case 'K': return [13];
    case 'J': return [];
    case '4': return layout.rules.fourDirection === 'both' ? [4] : [];
    default: return [Number(card)];
  }
}

/** Schritte einer Ringkugel bis zum eigenen Startfeld (Einfahrt ins Zielhaus). */
function stepsToStart(layout: Layout, p: Peg): number {
  if (p.pos.t !== 'ring') return Infinity;
  const sf = startField(p.color);
  return p.pos.lap ? mod(sf - p.pos.f, layout.ringSize) : layout.ringSize - mod(p.pos.f - sf, layout.ringSize);
}

/** Freie Zielhausplätze ab dem ersten (die Kugel läuft über alle bis zu ihrem Platz). */
function freeFinishRun(pegs: Peg[], color: number): number {
  let n = 0;
  while (n < FINISH_SLOTS && !pegs.some((q) => q.color === color && q.pos.t === 'fin' && q.pos.s === n)) n++;
  return n;
}

/** Mögliche Gesamtschrittzahlen, wenn man beliebig viele der Karten (je einmal) nacheinander auf dieselbe Kugel spielt. */
function stepSums(cards: Card[], layout: Layout): Set<number> {
  let sums = new Set<number>([0]);
  for (const c of cards) {
    const opts = forwardSteps(c, layout);
    const next = new Set(sums);
    for (const s of sums) for (const o of opts) next.add(s + o);
    sums = next;
  }
  return sums;
}

/** Kommt die Kugel mit einer Kombination der Karten ins Zielhaus (nicht zu kurz, nicht darüber hinaus)? */
function reachesHouse(sums: Set<number>, toStart: number, run: number): boolean {
  for (const s of sums) if (s > toStart && s <= toStart + run) return true;
  return false;
}

/**
 * Belegungen des Zielhauses, die entstehen, wenn genau `r` Schritte auf die Hauskugeln verteilt werden (eine 7 darf mehrere Kugeln
 * ziehen; Kugeln im Haus dürfen einander nicht überspringen). Von der tiefsten Kugel aus: jede rückt höchstens bis vor die nächste.
 */
function houseOutcomes(occ: boolean[], r: number, slot = FINISH_SLOTS - 1): boolean[][] {
  if (slot < 0) return r === 0 ? [occ] : [];
  if (!occ[slot]) return houseOutcomes(occ, r, slot - 1);
  const out: boolean[][] = [];
  for (let d = 0; d <= r && slot + d < FINISH_SLOTS; d++) {
    if (d > 0 && occ[slot + d]) break;
    const next = occ.slice();
    next[slot] = false;
    next[slot + d] = true;
    out.push(...houseOutcomes(next, r - d, slot - 1));
  }
  return out;
}

/** Kommt die Kugel mit den Karten ins Zielhaus? Zusätzlich zur Schrittsumme auf der Ringkugel: eine 7 (oder Joker als 7) kann Hauskugeln aufrücken und den Rest der Ringkugel geben. */
function handReachesHouse(cards: Card[], layout: Layout, pegs: Peg[], color: number, toStart: number): boolean {
  const run = freeFinishRun(pegs, color);
  if (reachesHouse(stepSums(cards, layout), toStart, run)) return true;
  const i = cards.findIndex((c) => c === '7' || c === 'JOKER');
  if (i < 0) return false;
  const occ = Array.from({ length: FINISH_SLOTS }, (_, k) => pegs.some((q) => q.color === color && q.pos.t === 'fin' && q.pos.s === k));
  if (!occ.some(Boolean)) return false;
  const sums = stepSums([...cards.slice(0, i), ...cards.slice(i + 1)], layout);
  for (const s0 of sums) {
    if (s0 > toStart) continue;
    for (let k = 1; k <= 7; k++) {
      const slot = s0 + k - toStart - 1;
      if (slot < 0 || slot >= FINISH_SLOTS) continue;
      for (const o of houseOutcomes(occ, 7 - k)) if (!o.slice(0, slot + 1).some(Boolean)) return true;
    }
  }
  return false;
}

/** Wert der Einfahrt ins Zielhaus gegenüber der Ringkugel (Zielhaus 600+, Ring höchstens 400) */
const HOUSE_ENTRY_VALUE = 200;

/**
 * Rückwärts über das Startfeld (4) lässt eine Kugel fast eine Runde "gewinnen". Das gilt nur, wenn sie danach auch ins Haus kommt:
 * mit den restlichen Handkarten (Kombination, ohne zu kurz oder darüber hinaus zu schießen) oder, wenn keine Handkarten mehr übrig
 * sind, mit der nächsten Hand (Anteil der ungesehenen Karten, die passen). Steht die Kugel schon kurz vor dem Haus, kostet das
 * Zurückgehen die Einfahrt, wenn die Hand vorher gereicht hätte und danach zu kurz ist oder darüber hinausschießt. Liefert den Abzug in Bewertungspunkten.
 */
function wrapPenalty(state: GameState, layout: Layout, player: number, play: Play, after: Peg[], risk: () => RiskModel, heldBy?: { partner: number; card: Card }): number {
  let penalty = 0;
  for (const m of play.moves) {
    if (m.t !== 'move' || m.steps >= 0) continue;
    const before = state.pegs.find((p) => p.id === m.peg)!;
    const now = after.find((p) => p.id === m.peg)!;
    if (before.pos.t !== 'ring' || now.pos.t !== 'ring') continue;
    const gain = pegValue(layout, now) - pegValue(layout, before);
    const toStart = stepsToStart(layout, now);
    const run = freeFinishRun(after, now.color);
    const hand = state.hands[player]!.slice();
    hand.splice(hand.indexOf(play.card), 1);
    // Zieht der Partner diese Kugel (er ist fertig und spielt für mich), zählt seine bekannte Tauschkarte zu den Karten, die sie ins Haus bringen können
    if (heldBy && state.hands[heldBy.partner]!.includes(heldBy.card) && controlledColors(state, layout, heldBy.partner).includes(now.color)) hand.push(heldBy.card);
    if (gain <= 0) {
      // Kein Sprung über das Startfeld: Kugel kurz vor dem Haus. Reichte die Hand vorher, nach dem Zurückgehen aber nicht mehr
      // (zu kurz oder darüber hinaus), geht die Einfahrt verloren.
      if (run > 0 && toStart <= 13 + run) {
        if (handReachesHouse(hand, layout, after, now.color, stepsToStart(layout, before)) && !handReachesHouse(hand, layout, after, now.color, toStart)) penalty += HOUSE_ENTRY_VALUE;
      }
      continue;
    }
    // run === 0: Hausplatz 0 ist besetzt, die Einfahrt ist blockiert; der Sprung über das Startfeld bringt dann nichts (hits = 0)
    if (handReachesHouse(hand, layout, after, now.color, toStart)) continue;
    // Bringt eine Kombination der Restkarten die Kugel genau aufs Startfeld zurück, ist sie dort bereit fürs Haus (Runden-Flag):
    // die Kugel gewinnt eine ganze Runde und steht nicht ungeschützt davor (z. B. 4 zurück, 4 vor)
    if (stepSums(hand, layout).has(toStart)) continue;
    // Solange noch Handkarten übrig sind, kommen keine neuen: die Kugel stünde bis zur nächsten Runde ungeschützt vor dem Haus
    if (hand.length > 0) {
      penalty += gain;
      continue;
    }
    // Hand leer: Chance, dass die nächste Hand (ca. drei Karten) einen passenden Schritt enthält
    const r = risk();
    let hits = 0;
    r.unseen.forEach((n, c) => {
      if (n > 0 && handReachesHouse([c], layout, after, now.color, toStart)) hits += n;
    });
    penalty += Math.pow(1 - hits / r.total, 3) * gain;
  }
  return penalty;
}

/** Hand ohne die gespielte Karte (eine Instanz) */
function restHand(hand: Card[], played: Card): Card[] {
  const i = hand.indexOf(played);
  return i < 0 ? hand : [...hand.slice(0, i), ...hand.slice(i + 1)];
}

/**
 * Sperrgefahr: Steht eine Teamkugel kurz vor dem Startfeld eines anderen Spielers (auch des Partners), dessen Kugeln noch im Heim sind,
 * und kommt dieser mit einer Starterkarte heraus, steht seine Kugel als Sperre davor. Kommt die Teamkugel dann nicht vorbei, muss
 * das Team im schlimmsten Fall die ganze Hand abwerfen. Wahrscheinlichkeit: Starterkarte auf der Hand (bekannte Tauschkarte des
 * Partners = sicher, sonst aus der Kartenzählung). Eigene Heimkugeln zählen nicht (die setzt der Bot selbst nicht ein).
 */
function blockadeRisk(state: GameState, layout: Layout, player: number, after: Peg[], risk: RiskModel, heldBy?: { partner: number; card: Card }, rest: Card[] = []): number {
  const friendly = teamColors(layout, player);
  // Nur gefährlich, wenn jede bewegliche Ringkugel des Teams betroffen wäre (sonst zieht das Team mit einer anderen Kugel)
  const mine = controlledColors(state, layout, player);
  const movers = after.filter((o) => mine.includes(o.color) && o.pos.t === 'ring' && !o.pos.lap);
  if (movers.length === 0) return 0;
  const starters = risk.unseen.get('A')! + risk.unseen.get('K')! + risk.unseen.get('JOKER')!;
  let notBlocked = 1;
  const exposed = new Set<number>();
  /** Freie Felder vor der nächsten möglichen Sperre je Kugel (die Sperre selbst ist nicht betretbar) */
  const room = new Map<number, number>();
  for (let q = 0; q < state.config.players; q++) {
    const h = state.hands[q]!.length;
    if (q === player || h === 0) continue;
    const known = heldBy && heldBy.partner === q ? heldBy.card : undefined;
    let p = 1 - Math.pow(1 - Math.min(1, starters / risk.total), h);
    if (known !== undefined) p = isStarter(known) ? 1 : 1 - Math.pow(1 - Math.min(1, starters / risk.total), h - 1);
    for (const c of layout.colorsOf[q]!) {
      const s = startField(c);
      if (!after.some((x) => x.color === c && x.pos.t === 'home')) continue;
      if (after.some((x) => x.pos.t === 'ring' && x.pos.f === s)) continue;
      const hit = movers.filter((o) => o.color !== c && blockReach(layout, o, s) === 1);
      if (hit.length === 0) continue;
      hit.forEach((o) => {
        exposed.add(o.id);
        room.set(o.id, Math.min(room.get(o.id) ?? Infinity, mod(s - (o.pos as { f: number }).f, layout.ringSize) - 1));
      });
      notBlocked *= 1 - p;
    }
  }
  if (!movers.every((o) => exposed.has(o.id))) return 0;
  // Eine Rest-4 (oder Joker als 4) zieht die Kugel immer vor der Sperre zurück: dann droht kein Totalabwurf
  const retreat = rest.some((c) => c === '4' || c === 'JOKER') || relievedByKnownCard(state, layout, player, after, movers, heldBy) ? BLOCKADE_RETREAT_FACTOR : 1;
  return (1 - notBlocked) * retreat * blockedHandShare(rest, Math.max(...[...room.values()]));
}

/** Schritte, die eine Karte vor einer Sperre braucht; 4, Bube und Joker sind trotz Sperre spielbar (zurück bzw. tauschen) */
function blockCardCost(card: Card): number {
  if (card === '4' || card === 'J' || card === 'JOKER') return 0;
  if (card === 'A') return 1;
  if (card === 'Q') return 12;
  if (card === 'K') return 13;
  return Number(card);
}

/**
 * Anteil der Resthand, der vor der Sperre nicht mehr gespielt werden kann (`room` freie Felder, kleinste Karten zuerst) und
 * deshalb verfällt, sobald das Team nicht weiterkommt. Wer mit einer großen Karte bis an die Sperre läuft, verliert so mehr
 * als wer mit kleineren Karten noch einen zweiten Zug behält.
 */
function blockedHandShare(rest: Card[], room: number): number {
  if (rest.length === 0) return 0;
  let left = Math.max(0, room);
  let playable = 0;
  for (const cost of rest.map(blockCardCost).sort((a, b) => a - b)) {
    if (cost > left) break;
    left -= cost;
    playable++;
  }
  return (rest.length - playable) / rest.length;
}

/** Spieler, dem die Farbe gehört */
function ownerOfColor(layout: Layout, color: number): number {
  return layout.colorsOf.findIndex((cs) => cs.includes(color));
}

/**
 * Hat jeder Besitzer der gesperrten Kugeln eine bekannte Tauschkarte (4, Joker, Bube), die er trotz der Sperre spielen kann?
 * Dann wirft er nicht die ganze Hand ab: die 4 zieht zurück, der Bube tauscht (sofern tauschbare Kugeln da sind).
 */
function relievedByKnownCard(state: GameState, layout: Layout, player: number, after: Peg[], stuck: Peg[], heldBy?: { partner: number; card: Card }): boolean {
  if (!heldBy || !['4', 'J', 'JOKER'].includes(heldBy.card)) return false;
  if (!stuck.every((o) => ownerOfColor(layout, o.color) === heldBy.partner)) return false;
  return playableCards(state, heldBy.partner, after).get(heldBy.card) === true;
}

/**
 * Eigene Kugel auf dem Startfeld des Partners: Der Partner kann dort keine Kugel herausbringen (Partnerkugeln werden nicht geschlagen),
 * solange sie steht. Voll gewertet bei bekannter Starterkarte (A, K, Joker) des Partners, sonst mit der Wahrscheinlichkeit aus der Kartenzählung.
 */
/** Sicher bekannte Starterkarte des Partners: die Blockade kostet ihm einen sicheren Start, doppelt so schwer wie eine nur vermutete */
const KNOWN_STARTER_FACTOR = 2;

function partnerStartBlock(state: GameState, layout: Layout, player: number, after: Peg[], risk: RiskModel, heldBy?: { partner: number; card: Card }): number {
  let worst = 0;
  const starters = risk.unseen.get('A')! + risk.unseen.get('K')! + risk.unseen.get('JOKER')!;
  for (const p of after) {
    if (p.pos.t !== 'ring' || ownerOfColor(layout, p.color) !== player) continue;
    for (let q = 0; q < state.config.players; q++) {
      if (q === player || layout.teamOf[q] !== layout.teamOf[player]) continue;
      for (const c of layout.colorsOf[q]!) {
        if (p.pos.f !== startField(c) || !after.some((o) => o.color === c && o.pos.t === 'home')) continue;
        // Hat der Partner gerade keine Karten (letzte Karte der Runde), bekommt er vor seinem nächsten Zug eine neue Hand: die Blockade zählt trotzdem
        const fresh = state.hands[q]!.length === 0;
        const h = fresh ? layout.rules.handSizes[(state.round + 1) % layout.rules.handSizes.length]! : state.hands[q]!.length;
        const known = !fresh && heldBy && heldBy.partner === q ? heldBy.card : undefined;
        const prob = known !== undefined && isStarter(known) ? KNOWN_STARTER_FACTOR : 1 - Math.pow(1 - Math.min(1, starters / risk.total), known !== undefined ? h - 1 : h);
        worst = Math.max(worst, prob);
      }
    }
  }
  return worst;
}

/**
 * Sprungfeld des Partners: Eine Partnerkugel kurz hinter ihrem Startfeld (weniger als 4 Felder) springt mit einer 4 rückwärts fast eine
 * Runde vor. Steht dort eine Kugel des Teams, ist der Sprung gesperrt (Partnerkugeln werden nicht geschlagen). Liefert den Wert der
 * gesperrten Sprünge in Bewertungspunkten, gewichtet mit der Wahrscheinlichkeit, dass der Partner eine 4 (oder einen Joker) hält.
 */
function partnerWrapBlocked(state: GameState, layout: Layout, player: number, pegs: Peg[], risk: RiskModel, heldBy?: { partner: number; card: Card }): number {
  const friendly = teamColors(layout, player);
  const fours = risk.unseen.get('4')! + risk.unseen.get('JOKER')!;
  let total = 0;
  for (const p of pegs) {
    if (p.pos.t !== 'ring' || p.pos.lap || progress(layout, p) >= 4 || ownerOfColor(layout, p.color) === player) continue;
    const q = ownerOfColor(layout, p.color);
    const h = state.hands[q]!.length;
    if (h === 0) continue;
    const to = mod(p.pos.f - 4, layout.ringSize);
    const landing = pegs.find((o) => o.pos.t === 'ring' && o.pos.f === to);
    if (!landing || !friendly.includes(landing.color)) continue;
    if (freeFinishRun(pegs, p.color) === 0) continue; // Haus voll: der Sprung bringt nichts
    const gain = pegValue(layout, { ...p, pos: { t: 'ring', f: to } }) - pegValue(layout, p);
    const known = heldBy && heldBy.partner === q ? heldBy.card : undefined;
    const prob = known === '4' || known === 'JOKER' ? 1 : 1 - Math.pow(1 - Math.min(1, fours / risk.total), known !== undefined ? h - 1 : h);
    total += prob * gain;
  }
  return total;
}

/** Grundgewicht, mit dem die Sperre des Partners durch die eigene frisch gestartete Kugel zählt (der Partner hat oft andere Karten) */
const SELF_BLOCK_BASE = 0.5;

/**
 * Sperre für den Partner: Der Zug startet eine eigene Kugel, die danach als Sperre auf dem Startfeld steht. Schwach bewertet,
 * wenn der Partner andere bewegliche Kugeln hat (dann zieht er mit denen) oder eine bekannte Tauschkarte (4, Bube mit tauschbaren
 * Kugeln, Joker), die er trotzdem spielen kann. Die eigenen Kugeln zählen nicht: sie zieht der Bot selbst weiter.
 */
function selfBlockRisk(state: GameState, layout: Layout, player: number, before: Peg[], after: Peg[], heldBy?: { partner: number; card: Card }): number {
  const friendly = teamColors(layout, player);
  const fresh = after.filter(
    (p) => friendly.includes(p.color) && p.pos.t === 'ring' && p.pos.f === startField(p.color) && before.find((q) => q.id === p.id)!.pos.t === 'home' && ownerOfColor(layout, p.color) === player,
  );
  if (fresh.length === 0) return 0;
  let risk = 0;
  for (let q = 0; q < state.config.players; q++) {
    if (q === player || layout.teamOf[q] !== layout.teamOf[player]) continue;
    // Ohne Handkarten (letzte Karte der Runde) bekommt der Partner vor seinem nächsten Zug eine neue Hand: die Sperre trifft ihn dann trotzdem
    // (bekannte Tauschkarten gibt es für die neue Hand noch nicht)
    const fresh0 = state.hands[q]!.length === 0;
    const mine = after.filter((o) => layout.colorsOf[q]!.includes(o.color));
    // Andere bewegliche Kugeln (auch im Zielhaus) lassen den Partner ziehen
    const movers = mine.filter((o) => o.pos.t === 'ring' && !o.pos.lap);
    if (movers.length === 0 || mine.some((o) => o.pos.t === 'fin' && o.pos.s < FINISH_SLOTS - 1)) continue;
    const exposed = movers.filter((o) => fresh.some((f) => blockReach(layout, o, (f.pos as { f: number }).f) === 1));
    if (exposed.length < movers.length) continue;
    const known = !fresh0 && heldBy && heldBy.partner === q ? heldBy : undefined;
    risk = Math.max(risk, SELF_BLOCK_BASE * (relievedByKnownCard(state, layout, player, after, movers, known) ? BLOCKADE_RETREAT_FACTOR : 1));
  }
  return risk;
}

/**
 * Eigener Abwurf: Kann der Bot nach dem Zug keine seiner Restkarten mehr spielen, muss er sie alle abwerfen
 * (Anzahl Karten), sonst 0. Bringt der Zug die letzte eigene Ringkugel ins Zielhaus, sind die Restkarten ohnehin tot:
 * gespielt hätten sie nur diese Kugel am Haus vorbei weitergetrieben. Dann kein Abzug.
 */
function ownDump(state: GameState, layout: Layout, player: number, after: Peg[], rest: Card[]): number {
  if (rest.length === 0) return 0;
  const own = layout.colorsOf[player]!;
  if (entersHouse(state.pegs, after) && !after.some((p) => own.includes(p.color) && p.pos.t === 'ring')) return 0;
  const playable = playableCards(state, player, after);
  return rest.some((c) => playable.get(c)) ? 0 : rest.length;
}

/** Anteil der Sperrgefahr, der bleibt, wenn nach dem Zug noch eine 4 (oder ein Joker) auf der Hand ist */
const BLOCKADE_RETREAT_FACTOR = 0.25;

/** Einfache Gegnerstrategie für die Vorausschau. */
const LOOKAHEAD_OPPONENT: LevelParams = { random: false, noise: 0, threat: 0.12, cardCost: 0.5, teamwork: false, fast: true };

/**
 * Zug eines Gegners in der Vorausschau. Steht sein Team kurz vor dem Sieg, sucht er (mit den gezogenen Händen) einen Zug, nach dem
 * er selbst oder ein Mitspieler, der vor mir dran ist, das Spiel gewinnen kann. Sonst die einfache Gegnerstrategie: sie würde sonst
 * eine Karte für einen Tausch oder Schlag auf eine ungeschützte Kugel von mir verschwenden und so den Sieg verschieben.
 */
function lookaheadOpponentAction(state: GameState, layout: Layout, player: number, rand: () => number): Extract<Action, { t: 'play' }> {
  const seat = state.current;
  const n = state.config.players;
  const team = layout.teamList[layout.teamOf[seat]!]!;
  const colors = team.flatMap((q) => layout.colorsOf[q]!);
  const open = state.pegs.filter((p) => colors.includes(p.color) && p.pos.t !== 'fin').length;
  if (layout.teams && open <= 2) {
    const offset = (q: number) => (q - player + n) % n;
    const mates = team.filter((q) => q !== seat && offset(q) > offset(seat) && state.hands[q]!.length > 0);
    const mk = (pl: number, play: Play): Extract<Action, { t: 'play' }> => {
      const a: Extract<Action, { t: 'play' }> = { t: 'play', player: pl, card: play.card, moves: play.moves };
      if (play.as !== undefined) a.as = play.as;
      return a;
    };
    for (const play of legalPlays(state, seat, true)) {
      const act = mk(seat, play);
      const next = applyAction(state, act, true);
      if (next.winners?.some((w) => layout.teamOf[w] === layout.teamOf[seat])) return act;
      for (const q of mates) {
        if (next.phase !== 'playing') break;
        const probe = { ...next, current: q };
        if (winningPlay(probe, layout, q, legalPlays(probe, q, true))) return act;
      }
    }
  }
  return chooseAction(state, seat, LOOKAHEAD_OPPONENT, rand);
}

/**
 * Vorausschau: für jeden Kandidaten werden mehrere mögliche Gegnerhände gezogen (aus den unbekannten Karten), der Zug
 * gespielt, die Gegner antworten mit einfacher Strategie, dann zieht der Bot seinen besten Folgezug. Mittelwert der
 * Bewertung der Stellung danach (gleiche Stichproben für alle Kandidaten).
 */
function lookaheadValues(state: GameState, layout: Layout, player: number, cands: Play[], params: LevelParams, rand: () => number): number[] {
  const la = params.lookahead!;
  const n = state.config.players;
  const full: Card[] = [];
  for (const r of ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as Card[]) for (let i = 0; i < 8; i++) full.push(r);
  for (let i = 0; i < 6; i++) full.push('JOKER');
  const remove = (c: Card) => {
    const i = full.indexOf(c);
    if (i >= 0) full.splice(i, 1);
  };
  state.discard.forEach(remove);
  state.hands[player]!.forEach(remove);
  // Teamspiel: die Karte, die ich dem Partner beim Tausch gegeben habe und die er noch hält, ist bekannt
  const known = new Map<number, Card>();
  for (const g of state.given ?? []) if (g.from === player && g.to !== player) known.set(g.to, g.card);
  known.forEach(remove);
  const sizes = state.hands.map((h) => h.length);
  const totals = cands.map(() => 0);
  const valueOf = (sim: GameState): number => {
    if (sim.winners) return layout.teamOf[sim.winners[0]!] === layout.teamOf[player] ? 5000 : -5000;
    if (sim.phase === 'playing' && sim.current === player && sim.hands[player]!.length > 0) {
      let best = -Infinity;
      for (const p of legalPlays(sim, player, true)) best = Math.max(best, evaluate(pegsAfterPlay(sim.pegs, layout, p), layout, player, params.threat, params.enemy, undefined, params.block, params.gap));
      if (best > -Infinity) return best;
    }
    return evaluate(sim.pegs, layout, player, params.threat, params.enemy, undefined, params.block, params.gap);
  };
  for (let s = 0; s < la.samples; s++) {
    const pool = full.slice();
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [pool[i], pool[j]] = [pool[j]!, pool[i]!];
    }
    const hands: Card[][] = sizes.map((_, q) => (q === player ? state.hands[q]!.slice() : []));
    for (let q = 0; q < n; q++) {
      if (q === player) continue;
      const k = known.get(q);
      hands[q] = k === undefined ? pool.splice(0, sizes[q]!) : [k, ...pool.splice(0, sizes[q]! - 1)];
    }
    for (let c = 0; c < cands.length; c++) {
      const sim = structuredClone(state);
      delete sim.suits;
      delete sim.given;
      sim.hands = hands.map((h) => h.slice());
      sim.deck = pool.slice();
      let cur = sim;
      const play = cands[c]!;
      const first: Extract<Action, { t: 'play' }> = { t: 'play', player, card: play.card, moves: play.moves };
      if (play.as !== undefined) first.as = play.as;
      cur = applyAction(cur, first, true);
      // Gleicher Horizont für alle Kandidaten: nur die Gegner, die vor meinem nächsten Platz in der Zugfolge dran sind. Ist der Bot
      // fertig (alle Kugeln im Haus), wird sein Zug automatisch übersprungen; ohne diese Grenze liefen die Gegner dann eine ganze
      // Runde weiter und der Zug ins Haus würde zu Unrecht bestraft.
      let prevOffset = 0;
      while (cur.phase === 'playing') {
        const offset = (cur.current - player + n) % n;
        if (offset <= prevOffset) break;
        prevOffset = offset;
        cur = applyAction(cur, params.winAware === false ? chooseAction(cur, cur.current, LOOKAHEAD_OPPONENT, rand) : lookaheadOpponentAction(cur, layout, player, rand), true);
      }
      totals[c]! += valueOf(cur);
    }
  }
  return totals.map((t) => t / la.samples);
}

/** Aufschlüsselung der Bewertung eines Kandidatenzugs (für die Analyse von Aufzeichnungen) */
export interface PlayTrace {
  play: Play;
  /** Bewertung der Stellung nach dem Zug */
  base: number;
  /** Einzelterme (nur gesetzte, Vorzeichen wie in der Summe) */
  terms: Record<string, number>;
  /** Mittelwert der Vorausschau (nur für die besten Kandidaten) */
  look?: number;
  /** Endwert, nach dem gewählt wird */
  total: number;
  chosen: boolean;
}

/** Ein Zug, der das Spiel sofort für das Team des Spielers beendet (nur Züge prüfen, die eine Kugel ins Haus bringen). */
function winningPlay(state: GameState, layout: Layout, player: number, plays: Play[]): Play | undefined {
  for (const play of plays) {
    if (!entersHouse(state.pegs, pegsAfterPlay(state.pegs, layout, play))) continue;
    const action: Extract<Action, { t: 'play' }> = { t: 'play', player, card: play.card, moves: play.moves };
    if (play.as !== undefined) action.as = play.as;
    const next = applyAction(state, action, true);
    if (next.winners?.some((w) => layout.teamOf[w] === layout.teamOf[player])) return play;
  }
  return undefined;
}

/** Wählt den Zug des Bots (der Spieler muss am Zug sein und mindestens einen legalen Zug haben). */
export function chooseAction(
  state: GameState,
  player: number,
  level: BotLevel | LevelParams,
  rand: () => number,
  trace?: PlayTrace[],
): Extract<Action, { t: 'play' }> {
  const params = typeof level === 'string' ? LEVEL_PARAMS[level] : level;
  const plays = legalPlays(state, player, params.fast);
  if (plays.length === 0) throw new Error('Kein legaler Zug');
  const layout = layoutFor(state.config);

  let best: Play = plays[Math.floor(rand() * plays.length)]!;
  // Ein Zug, der das Spiel sofort für das eigene Team gewinnt, geht allen Bewertungen vor
  const winning = params.random ? undefined : winningPlay(state, layout, player, plays);
  if (winning) best = winning;
  else if (!params.random) {
    const known = params.teamwork ? exchangeKnowledge(state, player) : {};
    const risk = params.risk && params.risk > 0 ? buildRisk(state, layout, player, params.risk) : undefined;
    const base: number[] = [];
    const extra: number[] = [];
    const termsOf: Record<string, number>[] = [];
    let wrapRisk: RiskModel | undefined;
    const sevenSafeNow = !!params.friendlyFire && layout.teams && plays.some((p) => p.card === '7' && friendlySent(state.pegs, pegsAfterPlay(state.pegs, layout, p), layout, player) === 0);
    const wasted: number[] = []; // Züge, die den letzten Starter ohne Start verbrauchen
    const startPossible = !!params.keepStarter && plays.some((p) => p.moves.some((m) => m.t === 'start'));
    const homePegs = controlledColors(state, layout, player);
    const hasHomePeg = state.pegs.some((p) => homePegs.includes(p.color) && p.pos.t === 'home');
    const counted = params.forceDump && layout.teams ? buildRisk(state, layout, player, 0) : undefined;
    for (const play of plays) {
      const after = pegsAfterPlay(state.pegs, layout, play);
      base.push(evaluate(after, layout, player, params.threat, params.enemy, risk, params.block, params.gap));
      let e = 0;
      const terms: Record<string, number> = {};
      const add = (k: string, v: number) => {
        if (v !== 0) terms[k] = v;
        e += v;
      };
      if (play.moves.some((m) => m.t === 'steal')) add('Karte gewonnen', params.steal ?? 25); // eine (unbekannte) Karte gewonnen
      add('Kartenwert', -params.cardCost * cardCost(state, layout, player, play));
      if (params.friendlyFire && layout.teams) add('eigene heimgeschickt', -params.friendlyFire * friendlySent(state.pegs, after, layout, player));
      if (params.friendlyFire && forcedSevenFire(state, layout, player, play, after, sevenSafeNow)) add('7 erzwingt Eigenschlag', -params.friendlyFire);
      // Eine Kugel ins Zielhaus zu bringen oder eine gegnerische zu schlagen geht vor: dann wird die erhaltene Karte auch früh gespielt
      if (known.received !== undefined && play.card === known.received && !entersHouse(state.pegs, after) && !capturesEnemy(state.pegs, after, teamColors(layout, player))) add('erhaltene Karte früh', -RECEIVED_CARD_DELAY);
      if (known.heldBy) add('Partnerkarte', PARTNER_CARD_WEIGHT * partnerCardGain(state, layout, player, known.heldBy.partner, known.heldBy.card, after, state.pegs, params.blockGiveup));
      if (params.wrapFinish) add('Rückwärts über Start', -params.wrapFinish * wrapPenalty(state, layout, player, play, after, () => (wrapRisk ??= buildRisk(state, layout, player, 0)), known.heldBy));
      // Der letzte Starter im Team wird nicht für einen Schritt im Haus o. Ä. verbraucht, wenn er eine Heimkugel herausbringen könnte
      if (startPossible && hasHomePeg && isStarter(play.card) && !play.moves.some((m) => m.t === 'start') && !entersHouse(state.pegs, after) && !capturesEnemy(state.pegs, after, teamColors(layout, player))
        && !restHand(state.hands[player]!, play.card).some(isStarter) && !(known.heldBy && isStarter(known.heldBy.card))) wasted.push(plays.indexOf(play));
      if (params.retreat && play.moves.some((m) => m.t === 'move' && m.steps < 0) && !entersHouse(state.pegs, after) && !capturesEnemy(state.pegs, after, teamColors(layout, player))) add('Rückzug', -params.retreat);
      if (counted && params.blockade) add('Sperrgefahr', -params.blockade * blockadeRisk(state, layout, player, after, counted, known.heldBy, restHand(state.hands[player]!, play.card)));
      if (counted && params.partnerStart) add('Auf Partner-Start', -params.partnerStart * partnerStartBlock(state, layout, player, after, counted, known.heldBy));
      if (counted && params.blockade) add('Sperre für Partner', -params.blockade * selfBlockRisk(state, layout, player, state.pegs, after, known.heldBy));
      if (counted && params.partnerWrap) add('Partner-4 gesperrt', -params.partnerWrap * (partnerWrapBlocked(state, layout, player, after, counted, known.heldBy) - partnerWrapBlocked(state, layout, player, state.pegs, counted, known.heldBy)));
      if (counted) add('eigener Abwurf', -params.forceDump! * ownDump(state, layout, player, after, restHand(state.hands[player]!, play.card)));
      if (counted) add('erzwungene Abwürfe', params.forceDump! * dumpBalance(state, layout, player, after, counted, known.heldBy));
      add('Rauschen', rand() * params.noise);
      termsOf.push(terms);
      extra.push(e);
    }
    // Nur, wenn ein Start ohne Sperrgefahr für den Partner möglich ist (sonst behält die Sperrrechnung das letzte Wort)
    if (wasted.length > 0) {
      const BLOCK_TERMS = ['Sperrgefahr', 'Auf Partner-Start', 'Sperre für Partner', 'Partner-4 gesperrt'];
      const cleanStart = plays.some((p, i) => p.moves.some((m) => m.t === 'start') && !BLOCK_TERMS.some((k) => termsOf[i]![k]));
      if (cleanStart) for (const i of wasted) { extra[i] = extra[i]! - params.keepStarter!; termsOf[i]!['Starter vergeudet'] = -params.keepStarter!; }
    }
    const scores = base.map((v, i) => v + extra[i]!);
    const order = plays.map((_, i) => i).sort((a, b) => scores[b]! - scores[a]!);
    best = plays[order[0]!]!;
    const looks = new Map<number, number>();
    const totals = new Map<number, number>(scores.map((v, i) => [i, v]));
    if (params.lookahead && plays.length > 1) {
      const top = order.slice(0, params.lookahead.k);
      const look = lookaheadValues(state, layout, player, top.map((i) => plays[i]!), params, rand);
      const w = params.lookahead.weight;
      let bestScore = -Infinity;
      top.forEach((i, c) => {
        const v = (1 - w) * base[i]! + w * look[c]! + extra[i]!;
        looks.set(i, look[c]!);
        totals.set(i, v);
        if (v > bestScore) {
          bestScore = v;
          best = plays[i]!;
        }
      });
    }
    if (trace) plays.forEach((play, i) => trace.push({ play, base: base[i]!, terms: termsOf[i]!, ...(looks.has(i) ? { look: looks.get(i)! } : {}), total: totals.get(i)!, chosen: play === best }));
  }
  const action: Extract<Action, { t: 'play' }> = { t: 'play', player, card: best.card, moves: best.moves };
  if (best.as !== undefined) action.as = best.as;
  return action;
}

/** Beim Kartentausch an den Partner: Wert einer Starterkarte, wenn er noch keine Kugel draußen hat (König zuerst, Joker zuletzt). */
const STARTER_GIFT: Record<string, number> = { K: 200, A: 195, JOKER: 190 };

/** Beim Tausch an den Partner: Abzug (Anteil von `giftPlayable`) für eine Nichtstarter-Karte, die er in der erwarteten Stellung nicht spielen kann. */
const UNPLAYABLE_GIFT = 0.5;

/**
 * Die Karte, die dem Partner am meisten hilft: bei lauter Kugeln im Heim eine Starterkarte, sonst die stärkste Karte.
 * Nie eine Karte, ohne die man sich selbst blockiert (Starterkarte nur abgeben, wenn man schon eine Kugel auf dem
 * Ring hat oder noch eine weitere Starterkarte behält).
 */
function cardForPartner(state: GameState, layout: Layout, player: number, hand: Card[], giftPlayable = 0, giftTactic = 0, keepLastStarter = false, keep: ReadonlySet<Card> = new Set(), giftBlock = false, giftUnplayable = UNPLAYABLE_GIFT): Card | undefined {
  const pegsOf = (who: number) => state.pegs.filter((p) => controlledColors(state, layout, who).includes(p.color));
  const partnerPegs = pegsOf(layout.giveTo[player]!);
  const partnerHome = partnerPegs.filter((p) => p.pos.t === 'home').length;
  const partnerOut = partnerPegs.filter((p) => p.pos.t === 'ring').length;
  const myPegs = pegsOf(player);
  // Spielt der Empfänger vor mir und für mich mit (weil er fertig ist), kommen meine Kugeln mit dem Starter heraus, den ich ihm gebe
  const receiverPlaysForMe = playsFor(state, layout, layout.giveTo[player]!, player) && firstPlayerOfTeam(state, layout, player) === layout.giveTo[player];
  // Spiele ich als Fertiger für den Partner und ist er in dieser Runde als Erster dran, startet er seine Heimkugeln mit dem Starter selbst:
  // sie zählen nicht als meine Heimkugeln (sonst behielte ich den einzigen Starter, und er müsste seine Hand abwerfen).
  const receiverFirst = firstPlayerOfTeam(state, layout, player) === layout.giveTo[player];
  const receiverColors = controlledColors(state, layout, layout.giveTo[player]!);
  const needStarter = myPegs.some((p) => p.pos.t === 'home' && !(receiverFirst && receiverColors.includes(p.color))) && !myPegs.some((p) => p.pos.t === 'ring') && !receiverPlaysForMe;
  const myStarters = hand.filter(isStarter).length;

  // Wer vom Team spielt in dieser Runde als Erster? Ist das der Empfänger (z. B. weil er fertig ist und für mich mitspielt) und
  // hat er keine spielbare Karte, würde er seine ganze Hand abwerfen: dann nur Karten geben, die er spielen kann (Starter eingeschlossen)
  const receiver = layout.giveTo[player]!;
  const firstOfTeam = firstPlayerOfTeam(state, layout, player);
  let mustHelp: Map<Card, boolean> | undefined;
  if (firstOfTeam === receiver && receiver !== player) {
    const map = playableCards(state, receiver, state.pegs);
    if (!state.hands[receiver]!.some((c) => map.get(c)) && hand.some((c) => map.get(c))) mustHelp = map;
  }

  // Eine spielbare Karte erspart dem Partner den Abwurf (und mir, meine Sperre für ihn zu räumen): Wert nach der Wahrscheinlichkeit,
  // dass seine übrigen Karten alle unspielbar wären
  let playable: Map<Card, number> | undefined; // Wahrscheinlichkeit, dass der Partner die Karte in der erwarteten Stellung spielen kann
  let dumpCards = 0;
  if (giftPlayable > 0) {
    const partner = layout.giveTo[player]!;
    const h = state.hands[partner]!.length;
    const counted = buildRisk(state, layout, player, 0);
    // Komme ich selbst heraus (eigene Starterkarte, sonst vielleicht eine vom Partner), sperrt meine Kugel auf dem Startfeld dem Partner den Weg
    const home = giftBlock && !myPegs.some((p) => p.pos.t === 'ring' && p.pos.f === startField(p.color)) ? myPegs.find((p) => p.pos.t === 'home') : undefined;
    let pOut = 0;
    if (home) {
      if (myStarters > 0) pOut = 1;
      else {
        let starters = 0;
        for (const c of ['A', 'K', 'JOKER'] as Card[]) starters += counted.unseen.get(c) ?? 0;
        pOut = 1 - Math.pow(1 - Math.min(1, starters / counted.total), h); // der Partner hält mindestens einen Starter, den er mir gibt
      }
    }
    const free = playableCards(state, partner, state.pegs);
    const blocked = home && pOut > 0 ? playableCards(state, partner, pegsAfterPlay(state.pegs, layout, { card: 'K', moves: [{ t: 'start', peg: home.id }] })) : free;
    playable = new Map<Card, number>();
    free.forEach((ok, c) => playable!.set(c, (1 - pOut) * (ok ? 1 : 0) + pOut * (blocked.get(c) ? 1 : 0)));
    let dead = 0;
    counted.unseen.forEach((n, c) => (dead += n * (1 - playable!.get(c)!)));
    dumpCards = h * Math.pow(Math.min(1, dead / counted.total), Math.max(0, h - 1));
  }

  let best: Card | undefined;
  let bestValue = -Infinity;
  for (const c of new Set(hand)) {
    if (keep.has(c)) continue;
    if (mustHelp && !mustHelp.get(c)) continue;
    if (isStarter(c) && needStarter && myStarters < 2 && (keepLastStarter || !mustHelp)) continue; // sonst komme ich selbst nicht mehr raus
    let value = KEEP_VALUE[c];
    if (isStarter(c) && partnerHome > 0) value = partnerOut === 0 ? STARTER_GIFT[c]! : value + 20;
    if (playable) {
      const p = playable.get(c)!;
      value += giftPlayable * dumpCards * p;
      if (giftBlock && !isStarter(c)) value -= giftPlayable * giftUnplayable * (1 - p); // eine Karte, die der Partner nicht spielen kann, ist verschenkt
    }
    if (giftTactic > 0) value += giftTactic * captureGain(state, layout, player, layout.giveTo[player]!, c);
    if (value > bestValue) {
      bestValue = value;
      best = c;
    }
  }
  return best;
}

/** Wer vom Team von `player` spielt in dieser Runde als Erster (ein fertiger Spieler spielt für den Partner mit)? */
function firstPlayerOfTeam(state: GameState, layout: Layout, player: number): number | undefined {
  for (let i = 0; i < state.config.players; i++) {
    const q = (state.current + i) % state.config.players;
    if (layout.teamOf[q] === layout.teamOf[player] && state.hands[q]!.length > 0) return q;
  }
  return undefined;
}

/** Spielt `who` (weil er fertig ist) auch die Kugeln von `player`, obwohl er nicht `player` ist? */
function playsFor(state: GameState, layout: Layout, who: number, player: number): boolean {
  return who !== player && layout.colorsOf[player]!.some((c) => controlledColors(state, layout, who).includes(c));
}

/**
 * Hat der Bot keine Kugel im Spiel (alle noch im Heim) und neben einem König oder Ass einen Joker, behält er die
 * Starterkarte, um selbst herauszukommen, und gibt den Joker dem Partner.
 */
function keepsStarterAndGivesJoker(state: GameState, layout: Layout, player: number, hand: Card[]): boolean {
  if (playsFor(state, layout, layout.giveTo[player]!, player) && firstPlayerOfTeam(state, layout, player) === layout.giveTo[player]) return false; // der Empfänger spielt für mich: er soll den Starter bekommen
  const mine = state.pegs.filter((p) => controlledColors(state, layout, player).includes(p.color));
  const noneInPlay = mine.some((p) => p.pos.t === 'home') && !mine.some((p) => p.pos.t === 'ring');
  return noneInPlay && hand.includes('JOKER') && (hand.includes('K') || hand.includes('A'));
}

/**
 * Karten der Hand, die der Bot beim Tausch behalten muss, weil er mit ihnen eine Kugel ins Zielhaus bringt (dort ist sie sicher).
 * `win`: Karten, die das Spiel für das Team sofort gewinnen. Beim Tausch kommt der Partner erst nach mir dran, und bis dahin
 * kann sich die Stellung ändern (oder er spielt ganz andere Karten): eine solche Karte gebe ich nicht her.
 */
function houseCards(state: GameState, layout: Layout, player: number, hand: Card[]): { win: Set<Card>; house: Set<Card> } {
  const win = new Set<Card>();
  const house = new Set<Card>();
  for (const c of new Set(hand)) {
    const probe: GameState = { ...state, phase: 'playing', current: player, hands: state.hands.map((h, q) => (q === player ? [c] : h)) };
    const plays = legalPlays(probe, player, false); // nicht schnell: die 7 mit Aufteilung bringt oft erst Kugeln ins Haus
    if (!plays.some((p) => entersHouse(state.pegs, pegsAfterPlay(state.pegs, layout, p)))) continue;
    house.add(c);
    if (winningPlay(probe, layout, player, plays)) win.add(c);
  }
  return { win, house };
}

/** Einzelspiel: Bot zieht blind eine Karte des rechten Nachbarn. */
export function chooseDraw(state: GameState, player: number, rand: () => number): Extract<Action, { t: 'draw' }> {
  const theirs = state.hands[(player + 1) % state.config.players]!;
  return { t: 'draw', player, idx: Math.floor(rand() * theirs.length) };
}

/** Wählt die Karte, die der Bot beim Kartentausch abgibt. */
export function chooseExchange(state: GameState, player: number, level: BotLevel | LevelParams, rand: () => number): Extract<Action, { t: 'exchange' }> {
  const hand = state.hands[player]!;
  const layout = layoutFor(state.config);
  const params = typeof level === 'string' ? LEVEL_PARAMS[level] : level;
  let card: Card = hand[Math.floor(rand() * hand.length)]!;
  if (level !== 'beginner') {
    const sorted = hand.slice().sort((a, b) => KEEP_VALUE[a] - KEEP_VALUE[b]);
    const target = layout.giveTo[player]!;
    const helps = layout.teamOf[target] === layout.teamOf[player];
    // Karten, mit denen ich selbst ins Haus komme (Sieg zuerst), behalte ich, solange eine andere Karte zum Abgeben bleibt
    const { win, house } = helps ? houseCards(state, layout, player, hand) : { win: new Set<Card>(), house: new Set<Card>() };
    // Sind alle Karten Hauskarten, bleiben nur die Gewinnkarten bei mir (sind auch alle gewinnend, gebe ich eine ab: die übrigen gewinnen ebenfalls)
    const keep = hand.some((c) => !house.has(c)) ? house : hand.some((c) => !win.has(c)) ? win : new Set<Card>();
    card = sorted.find((c) => !keep.has(c)) ?? sorted[0]!; // die unwichtigste Karte
    if (params.teamwork && helps) card = cardForPartner(state, layout, player, hand, params.giftPlayable, params.giftTactic, params.keepLastStarter, keep, params.giftBlock, params.giftUnplayable) ?? card;
    if (helps && keepsStarterAndGivesJoker(state, layout, player, hand)) card = 'JOKER';
  }
  return { t: 'exchange', player, card };
}
