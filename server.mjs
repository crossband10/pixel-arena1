import http from 'node:http';
import { randomInt } from 'node:crypto';
import { execFile } from 'node:child_process';

const { createRoom, joinRoom, action, view, tick } = (() => {
  const heroes = {
    1: {
      name: '마법사', role: '서포트', hp: 5, armor: 3, atk: 2, move: 1, range: 2, targets: 2, type: '원거리', color: '#a384ff',
      skills: [
        ['치유', '자신을 뺀 아군을 대상으로 골라 체력을 2 회복합니다.'],
        ['강화', '자신을 뺀 아군의 공격력을 라운드 끝까지 2 올립니다. 중첩되지 않습니다.'],
        ['부활', '쓰러진 아군 위치 1칸 이내에 가면 체력 4로 부활시킵니다. 라운드당 1회, 그 턴에는 공격·치유·강화를 못 합니다.']
      ]
    },
    2: {
      name: '가드', role: '탱커', hp: 9, armor: 4, atk: 2, move: 2, range: 1, targets: 1, type: '근거리', color: '#62b7ff',
      skills: [
        ['튕겨내기', '원거리 피해를 1 줄이고 공격자에게 고정 피해 3을 반사합니다.'],
        ['거점 방어', '거점 안에서 라운드당 한 번 추가 방어력 4를 얻습니다. 거점을 벗어나면 남은 추가 방어력이 사라집니다.'],
        ['반감', '근거리 캐릭터에게 받는 피해가 2 감소합니다.']
      ]
    },
    3: {
      name: '도박꾼', role: '특수', hp: 6, armor: 2, atk: 1, move: 2, range: 2, targets: 2, type: '원거리', color: '#ffc66c',
      skills: [
        ['도박', '머리 위 숫자(공격력)가 매 턴 1~6으로 바뀝니다.'],
        ['조커', '라운드 첫 턴부터 끝까지 양 팀의 스피드 순서를 반전합니다.'],
        ['잭팟', '공격력이 6으로 고정됩니다. 도박과 조커를 가져야 등장합니다.']
      ]
    },
    4: {
      name: '궁수', role: '딜러', hp: 6, armor: 0, atk: 3, move: 2, range: 3, targets: 1, type: '원거리', color: '#64d6a0',
      skills: [
        ['극공', '사거리가 1칸, 공격력이 6으로 바뀝니다.'],
        ['관통', '적의 기본 방어력과 추가 방어력을 모두 무시합니다.'],
        ['조준', '대상과의 거리 1/2/3칸에 따라 공격력이 1/2/3 증가합니다.']
      ]
    },
    5: {
      name: '도적', role: '딜러', hp: 7, armor: 1, atk: 5, move: 3, range: 1, targets: 1, type: '근거리', color: '#ff788e',
      skills: [
        ['기습', '대상의 주변 1칸에 다른 적이 없으면 피해가 2 증가합니다.'],
        ['은신', '이동 경로와 도착 위치를 상대에게 숨깁니다. 공격할 때 공개되며 은신 중에도 공격받을 수 있습니다. 은신 중 거점 점령은 불가합니다.'],
        ['일격', '적이 쓰러질 때마다 자신의 공격력이 1 증가합니다.']
      ]
    }
  };

  const ids = [1, 2, 3, 4, 5];
  const distance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const baseAtk = u => u.s === 3 ? u.num : u.s === 4 && u.skills.includes(0) ? 6 : heroes[u.s].atk;
  const totalAtk = u => baseAtk(u) + u.atkBonus + u.gain + (u.buff ? 2 : 0);
  const rangeOf = u => u.s === 4 && u.skills.includes(0) ? 1 : heroes[u.s].range;

  function randInt(n) {
    const a = new Uint32Array(1);
    globalThis.crypto.getRandomValues(a);
    return a[0] % n;
  }

  const token = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(18)), b => b.toString(16).padStart(2, '0')).join('');
  const choose = a => a[randInt(a.length)];
  const copy = x => structuredClone(x);
  const point = { x: 4, y: 4 };
  const inside = (x, y) => x >= 0 && x < 9 && y >= 0 && y < 9;
  const alive = r => r.units.filter(u => u.alive);
  const hero = u => heroes[u.s];
  const has = (u, n) => u.skills.includes(n);
  const occupied = (r, x, y, except) => alive(r).some(u => u !== except && u.x === x && u.y === y);
  const dirs = s => s === 1 || s === 3 ? [[1, 1], [1, -1], [-1, 1], [-1, -1]] :
    s === 5 ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] :
    [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const timed = () => Date.now() + 20000;
  const player = () => ({ token: token(), team: null, skills: {}, score: 0, lastPoint: true, done: false, deadline: null, offers: [], picks: 0 });

  function createRoom(code) {
    return {
      code, players: [player()], phase: 'lobby', round: 1, turn: 1, units: [], pending: [null, null],
      orders: [{}, {}], moveLists: [[], []], frames: [], playStart: 0, playMs: 0, outcome: null, reverse: false,
      notes: [[], []], updated: Date.now()
    };
  }
  function joinRoom(r) {
    if (r.players.length !== 1 || r.phase !== 'lobby') throw Error('이미 시작했거나 가득 찬 방이에요.');
    r.players.push(player());
    r.phase = 'team';
    r.updated = Date.now();
  }
  function resetDone(r, phase, limit = true) {
    r.phase = phase;
    r.pending = [null, null];
    for (const p of r.players) {
      p.done = false;
      p.deadline = limit ? timed() : null;
    }
  }
  function offers(p) {
    return p.team.flatMap(s => {
      const owned = p.skills[s] || [];
      const left = [0, 1, 2].filter(i => !owned.includes(i) && !(s === 3 && i === 2 && !(owned.includes(0) && owned.includes(1))));
      return left.length ? [{ s, i: choose(left) }] : [];
    });
  }
  function nextOffer(p) {
    p.offers = p.picks > 0 ? offers(p) : [];
    if (!p.offers.length) { p.done = true; p.deadline = null; }
    else { p.done = false; p.deadline = timed(); }
  }
  function startRound(r) {
    r.turn = 1; r.reverse = false; r.jokerActivation = null; r.frames = []; r.outcome = null; r.notes = [[], []];
    r.units = r.players.flatMap((p, side) => p.team.map(s => {
      const h = heroes[s];
      return {
        s, side, x: null, y: null, hp: h.hp, armor: h.armor, fort: 0, bonus: 0, atkBonus: 0, gain: 0,
        skills: [...(p.skills[s] || [])], alive: true, hidden: false, fortUsed: false, teleUsed: false, joker: false, num: 1, buff: false, reviveTurn: 0, revived: false
      };
    }));
    resetDone(r, 'augment');
    for (const p of r.players) {
      p.picks = r.round === 1 ? 1 : 1 + (p.lastPoint ? 0 : 1);
      nextOffer(p);
    }
    advance(r);
  }
  function selectOffer(p, index) {
    const o = p.offers[index];
    if (!o) throw Error('선택할 증강이 없어요.');
    (p.skills[o.s] ??= []).push(o.i);
    p.picks--;
    nextOffer(p);
  }
  function startPlace(r) {
    for (const u of r.units) u.skills = [...(r.players[u.side].skills[u.s] || [])];
    resetDone(r, 'place');
  }
  function unplaced(r, side) {
    return r.units.filter(u => u.side === side && u.x === null);
  }
  function place(r, side, s, x) {
    const p = r.players[side], u = unplaced(r, side).find(v => v.s === s), y = side ? 8 : 0;
    if (!u || !Number.isInteger(x) || x < 0 || x > 8 || occupied(r, x, y)) throw Error('배치할 수 없는 칸이에요.');
    r.pending[side] = { s, x, y };
    p.done = true;
    p.deadline = null;
  }
  function startMove(r) {
    resetDone(r, 'move');
    r.orders = [{}, {}]; r.moveLists = [[], []]; r.turnEffects = [];
    r.motionEvents = []; r.moveGroup = [];
    for (const u of alive(r).filter(v => v.s === 3)) {
      if (has(u, 2)) u.num = 6;
      else if (has(u, 0)) u.num = 1 + randInt(6);
      if (has(u, 1) && !u.joker) {
        u.joker = true; r.reverse = true; r.turnEffects.push(skillFx(u, '조커'));
        r.jokerActivation ??= { turn: r.turn, sides: [] };
        if (!r.jokerActivation.sides.includes(u.side)) r.jokerActivation.sides.push(u.side);
      }
    }
    for (let side = 0; side < 2; side++) {
      r.moveLists[side] = alive(r).filter(u => u.side === side)
        .sort((a, b) => r.reverse ? a.s - b.s : b.s - a.s).map(u => u.s);
    }
    r.moveActive = [null, null];
    syncMoveTurns(r);
  }
  function moveSpeed(r) {
    const heads = r.moveLists.map(list => list[0]).filter(s => s !== undefined);
    return heads.length ? (r.reverse ? Math.min(...heads) : Math.max(...heads)) : null;
  }
  function syncMoveTurns(r) {
    const speed = moveSpeed(r);
    for (let side = 0; side < 2; side++) {
      const p = r.players[side], head = r.moveLists[side][0];
      const active = head !== undefined && head === speed ? head : null;
      p.done = head === undefined;
      if (active !== r.moveActive[side]) {
        r.moveActive[side] = active;
        p.deadline = active === null ? null : timed();
      } else if (active === null) p.deadline = null;
    }
  }
  function skillFx(u, name) {
    return { kind: 'skill', name, x: u.x, y: u.y, side: u.side, hidden: u.hidden };
  }
  function validMove(r, u, x, y, tele = false) {
    if (!inside(x, y) || !Number.isInteger(x) || !Number.isInteger(y)) return false;
    if (tele) return false;
    const dx = x - u.x, dy = y - u.y;
    if (!dx && !dy) return true;
    const n = Math.max(Math.abs(dx), Math.abs(dy));
    return n <= hero(u).move && dirs(u.s).some(([a, b]) => dx === a * n && dy === b * n);
  }
  function availableMoves(r, u) {
    const out = [];
    for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) {
      if (x === u.x && y === u.y || occupied(r, x, y, u)) continue;
      if (validMove(r, u, x, y, false)) {
        const dx = Math.sign(x - u.x), dy = Math.sign(y - u.y), n = distance(u, { x, y });
        let clear = true;
        for (let k = 1; k <= n; k++) if (occupied(r, u.x + dx * k, u.y + dy * k, u)) { clear = false; break; }
        if (clear) out.push({ x, y, tele: false });
      } else if (validMove(r, u, x, y, true)) out.push({ x, y, tele: true });
    }
    return out;
  }
  function autoMove(r, u) {
    const choices = availableMoves(r, u);
    const zoneDistance = v => Math.max(0, Math.abs(v.x - 4) - 1, Math.abs(v.y - 4) - 1);
    const centerSteps = v => Math.abs(v.x - 4) + Math.abs(v.y - 4);
    choices.sort((a, b) => zoneDistance(a) - zoneDistance(b) || distance(a, point) - distance(b, point) || centerSteps(a) - centerSteps(b) ||
      Number(a.tele) - Number(b.tele) || distance(u, a) - distance(u, b) || a.y - b.y || a.x - b.x);
    return choices[0] || { x: u.x, y: u.y, tele: false };
  }
  function move(r, side, x, y, tele = false, automatic = false) {
    const s = r.moveActive[side];
    if (s === null || s === undefined) throw Error('상대의 스피드 차례를 기다려요.');
    const u = alive(r).find(v => v.side === side && v.s === s);
    if (!u || !validMove(r, u, x, y, tele)) throw Error('이동할 수 없는 칸이에요.');
    if (x === u.x && y === u.y && (!automatic || availableMoves(r, u).length))
      throw Error('다른 칸으로 이동해야 해요.');
    if (x !== u.x || y !== u.y) {
      const dx = Math.sign(x - u.x), dy = Math.sign(y - u.y), n = distance(u, { x, y });
      const cells = tele ? [{ x, y }] : Array.from({ length: n }, (_, i) => ({ x: u.x + dx * (i + 1), y: u.y + dy * (i + 1) }));
      if (cells.some(c => alive(r).some(v => v !== u && (!v.hidden || v.side === side) && v.x === c.x && v.y === c.y)))
        throw Error('다른 캐릭터가 이동 경로를 막고 있어요.');
    }
    r.orders[side][s] = { x, y, tele };
    r.moveLists[side].shift();
    const cmd = { x, y, tele };
    r.moveGroup.push({ u, cmd, reason: moveReason(r, u, cmd) });
    if (!r.moveLists.some(list => list[0] === s)) finishMoveGroup(r, s);
    syncMoveTurns(r);
  }
  function moveReason(r, u, cmd) {
    const { x, y, tele } = cmd;
    if (x === u.x && y === u.y) return null;
    if (!validMove(r, u, x, y, tele)) return 'blocked';
    if (tele) return occupied(r, x, y, u) ? 'blocked' : null;
    const dx = Math.sign(x - u.x), dy = Math.sign(y - u.y), n = distance(u, { x, y });
    for (let k = 1; k <= n; k++) {
      const b = alive(r).find(v => v !== u && v.x === u.x + dx * k && v.y === u.y + dy * k);
      if (b) {
        if (b.s === 5 && b.hidden) r.notes[u.side].push('은신한 도적이 이동을 막았습니다.');
        return 'blocked';
      }
    }
    return null;
  }
  function describeMove(u, cmd, reason) {
    return {
      side: u.side, s: u.s, from: { x: u.x, y: u.y }, to: { x: cmd.x, y: cmd.y }, reason,
      hidden: !!u.hidden || u.s === 5 && has(u, 1) && !reason && (u.x !== cmd.x || u.y !== cmd.y)
    };
  }
  function finishMoveGroup(r, speed) {
    const group = r.moveGroup;
    const moving = a => !a.reason && (a.cmd.x !== a.u.x || a.cmd.y !== a.u.y);
    const collided = group.filter(a => moving(a) && group.some(b => b !== a && moving(b) && b.cmd.x === a.cmd.x && b.cmd.y === a.cmd.y));
    for (const a of collided) a.reason = 'collision';
    const units = group.map(({ u, cmd, reason }) => describeMove(u, cmd, reason)), effects = [];
    for (const { u, cmd, reason } of group) {
      if (reason || cmd.x === u.x && cmd.y === u.y) continue;
      u.x = cmd.x; u.y = cmd.y;
      if (cmd.tele) { u.teleUsed = true; effects.push(skillFx(u, '순간이동')); }
      if (u.s === 5 && has(u, 1)) { u.hidden = true; effects.push(skillFx(u, '은신')); }
    }
    revive(r, effects);
    fort(r, effects);
    r.motionEvents.push({ id: [r.round, r.turn, speed].join(':'), speed, units, effects });
    r.moveGroup = [];
  }
  function fort(r, effects = null) {
    for (const u of alive(r).filter(v => v.s === 2 && has(v, 1))) {
      if (distance(u, point) > 1) u.fort = 0;
      else if (!u.fortUsed) { u.fort = 4; u.fortUsed = true; if (effects) effects.push(skillFx(u, '거점 방어')); }
    }
  }
  function revive(r, effects) {
    for (const m of alive(r).filter(u => u.s === 1 && has(u, 2) && !u.revived)) {
      const v = r.units.find(v => v.side === m.side && !v.alive && v.x !== null && distance(m, v) <= 1 && !occupied(r, v.x, v.y));
      if (!v) continue;
      Object.assign(v, { alive: true, hp: 4, armor: heroes[v.s].armor, fort: 0, bonus: 0, atkBonus: 0, gain: 0, buff: false, hidden: false });
      m.revived = true; m.reviveTurn = r.turn; effects.push(skillFx(m, '부활'));
    }
  }
  function consume(u, n, pierce = false) {
    if (!pierce) for (const k of ['fort', 'bonus', 'armor']) { const a = Math.min(u[k], n); u[k] -= a; n -= a; }
    u.hp -= n;
  }
  function resolve(r) {
    r.frames = [{ ms: 180, units: copy(r.units), effects: [] }];
    if (r.turnEffects?.length) r.frames.push({
      ms: 1700, stage: 'skill', speed: 3,
      sides: [...new Set(r.turnEffects.map(e => e.side))], units: copy(r.units), effects: copy(r.turnEffects)
    });
    const startFx = []; revive(r, startFx);
    if (startFx.length) r.frames.push({ ms: 1700, stage: 'skill', speed: 1, sides: [...new Set(startFx.map(e => e.side))], units: copy(r.units), effects: startFx });
    const order = r.reverse ? [1, 2, 3, 4, 5] : [5, 4, 3, 2, 1];
    for (const s of order) {
      const sides = [...new Set(alive(r).filter(u => u.s === s).map(u => u.side))];
      const events = [], skillEffects = [];
      for (const u of alive(r).filter(v => v.s === s)) {
        if (u.s === 1 && u.reviveTurn === r.turn) continue;
        const h = hero(u), range = rangeOf(u);
        const enemies = alive(r).filter(v => v.side !== u.side && distance(u, v) <= range)
          .sort((a, b) => distance(u, a) - distance(u, b) || a.hp - b.hp || b.s - a.s);
        const friends = u.s === 1 ? alive(r).filter(v => v.side === u.side && v !== u && distance(u, v) <= range && (has(u, 0) && v.hp < hero(v).hp || has(u, 1) && !v.buff))
          .sort((a, b) => a.hp / hero(a).hp - b.hp / hero(b).hp || distance(u, a) - distance(u, b) || b.s - a.s) : [];
        const targets = [...friends, ...enemies].slice(0, h.targets);
        if (targets.length && u.hidden) u.hidden = false;
        for (const v of targets) {
          if (v.side === u.side) { events.push({ u, v, friend: true, heal: has(u, 0), buff: has(u, 1) }); continue; }
          let dmg = totalAtk(u);
          if (u.s === 4 && has(u, 2)) dmg += Math.min(3, distance(u, v));
          if (u.s === 5 && has(u, 0) && !alive(r).some(a => a.side === v.side && a !== v && distance(a, v) <= 1)) dmg += 2;
          events.push({ u, v, dmg, typ: h.type, pierce: u.s === 4 && has(u, 1) });
        }
      }
      const effects = skillEffects, reflections = [];
      for (const e of events) {
        const { u, v } = e;
        if (e.friend) {
          const at = { x: v.x, y: v.y, side: v.side, actor: u.s, hidden: v.hidden, from: { x: u.x, y: u.y } };
          if (e.heal) { const amount = Math.min(2, hero(v).hp - v.hp); v.hp += amount; effects.push({ kind: 'heal', n: amount, ...at }); }
          if (e.buff && !v.buff) { v.buff = true; effects.push({ ...skillFx(v, '강화'), hidden: v.hidden }); }
          continue;
        }
        let dmg = e.dmg;
        if (v.s === 2 && has(v, 0) && e.typ === '원거리') {
          dmg = Math.max(0, dmg - 1); reflections.push({ u: v, v: u, dmg: 3 }); effects.push(skillFx(v, '튕겨내기'));
        }
        if (v.s === 2 && has(v, 2) && e.typ === '근거리') dmg = Math.max(0, dmg - 2);
        consume(v, dmg, e.pierce);
        effects.push({ kind: 'hit', x: v.x, y: v.y, n: dmg, side: v.side, actor: u.s, hidden: v.hidden, from: { x: u.x, y: u.y } });
      }
      for (const e of reflections) { consume(e.v, e.dmg); effects.push({ kind: 'hit', x: e.v.x, y: e.v.y, n: e.dmg, side: e.v.side, hidden: e.v.hidden }); }
      const dead = alive(r).filter(v => v.hp <= 0);
      for (const v of dead) v.alive = false;
      for (const v of dead) for (const w of alive(r).filter(w => w.side !== v.side && w.s === 5 && has(w, 2))) { w.gain++; effects.push(skillFx(w, '일격')); }
      r.frames.push({ ms: events.length || effects.length ? 1850 : 90, stage: 'attack', speed: s, sides, units: copy(r.units), effects });
    }
    const inZone = alive(r).filter(u => distance(u, point) <= 1 && !u.hidden);
    const contested = inZone.some(u => u.side === 0) && inZone.some(u => u.side === 1);
    const on = contested ? null : inZone.find(u => r.hold === u.s + ':' + u.side) || [...inZone].sort((a, b) => b.s - a.s)[0];
    r.contested = contested;
    if (on) { if (r.hold === on.s + ':' + on.side) r.holdCount++; else { r.hold = on.s + ':' + on.side; r.holdCount = 1; } }
    else { r.hold = null; r.holdCount = 0; }
    const left = [0, 1].map(side => alive(r).some(u => u.side === side));
    r.outcome = r.holdCount >= 3 ? { winner: on.side, reason: '거점 점령' } :
      !left[0] && !left[1] ? { winner: -1, reason: '동시 전멸' } :
      !left[0] || !left[1] ? { winner: left[0] ? 0 : 1, reason: '상대 전멸' } : null;
    if (!r.outcome && r.turn >= 30) {
      const value = side => {
        const team = alive(r).filter(u => u.side === side);
        return [team.filter(u => !u.hidden && distance(u, point) <= 1).length, team.length,
          team.reduce((n, u) => n + u.hp + u.armor + u.fort + u.bonus, 0)];
      };
      const a = value(0), b = value(1), i = a.findIndex((v, j) => v !== b[j]);
      r.outcome = { winner: i < 0 ? -1 : a[i] > b[i] ? 0 : 1, reason: i < 0 ? '제한 턴 동률' : '제한 턴 판정' };
    }
    const last = r.motionEvents?.at(-1), collision = last?.units.some(u => u.reason === 'collision');
    r.phase = 'play'; r.playStart = Date.now() + (collision ? 2400 : 1500); r.playMs = r.frames.reduce((n, f) => n + f.ms, 0);
  }
  function finishRound(r) {
    if (r.outcome.winner >= 0) r.players[r.outcome.winner].score++;
    for (let s = 0; s < 2; s++) r.players[s].lastPoint = r.outcome.winner === s;
    r.phase = r.players.some(p => p.score >= 2) ? 'end' : 'result';
    r.resultUntil = Date.now() + 6000;
  }
  function advance(r) {
    if (r.players.length < 2) return;
    if (r.phase === 'augment' && r.players.every(p => p.done)) { startPlace(r); return; }
    if (r.phase === 'place' && r.players.every(p => p.done)) {
      for (let side = 0; side < 2; side++) {
        const c = r.pending[side]; if (c) { const u = r.units.find(v => v.side === side && v.s === c.s); u.x = c.x; u.y = c.y; }
      }
      if (!r.units.some(u => u.x === null)) { r.hold = null; r.holdCount = 0; fort(r); startMove(r); }
      else { resetDone(r, 'place'); for (let s = 0; s < 2; s++) if (!unplaced(r, s).length) { r.players[s].done = true; r.players[s].deadline = null; } }
      return;
    }
    if (r.phase === 'move' && r.players.every(p => p.done)) { resolve(r); return; }
  }
  function tick(r) {
    const now = Date.now();
    if (['augment', 'place', 'move'].includes(r.phase)) {
      const phase = r.phase;
      for (let side = 0; side < 2; side++) {
        const p = r.players[side]; if (p.done || !p.deadline || p.deadline > now) continue;
        if (phase === 'augment') selectOffer(p, 0);
        if (phase === 'place') { const u = unplaced(r, side)[0]; if (u) { let x = 0; while (x < 9 && occupied(r, x, side ? 8 : 0)) x++; place(r, side, u.s, x); } else { p.done = true; p.deadline = null; } }
        if (phase === 'move') { const u = alive(r).find(v => v.side === side && v.s === r.moveActive[side]); if (u) { const c = autoMove(r, u); move(r, side, c.x, c.y, c.tele, true); } }
      }
      advance(r);
    } else if (r.phase === 'play' && now >= r.playStart + r.playMs) {
      if (r.outcome) finishRound(r); else { r.turn++; startMove(r); }
    } else if (r.phase === 'result' && now >= r.resultUntil) { r.round++; startRound(r); }
  }
  function action(r, side, a) {
    tick(r);
    const p = r.players[side];
    if (a.type === 'team' && r.phase === 'team' && !p.done) {
      const t = a.team;
      if (!Array.isArray(t) || t.length < 1 || t.length > 3 || new Set(t).size !== t.length || t.some(s => !ids.includes(s)) || t.reduce((n, s) => n + s, 0) > 9)
        throw Error('팀 구성 조건을 확인하세요.');
      p.team = [...t]; p.done = true;
      if (r.players.every(v => v.done)) startRound(r);
    } else if (a.type === 'augment' && r.phase === 'augment' && !p.done) {
      if (!Number.isInteger(a.index) || a.index < 0 || a.index >= p.offers.length) throw Error('증강을 선택하세요.');
      selectOffer(p, a.index); advance(r);
    } else if (a.type === 'place' && r.phase === 'place' && !p.done) { place(r, side, a.s, a.x); advance(r); }
    else if (a.type === 'move' && r.phase === 'move' && !p.done) { move(r, side, a.x, a.y, !!a.tele); advance(r); }
    else throw Error('현재 단계에서는 실행할 수 없어요.');
    r.updated = Date.now();
  }
  function view(r, side) {
    const p = r.players[side], other = r.players[1 - side];
    const filterUnits = units => units.filter(u => u.x !== null).map(u => {
      if (u.side !== side && u.hidden && u.alive) return { ...u, x: null, y: null };
      return { ...u };
    });
    const frames = r.phase === 'play' ? r.frames.map(f => ({
      ms: f.ms, stage: f.stage, speed: f.speed, sides: f.sides, units: filterUnits(f.units),
      effects: f.effects.filter(e => !e.hidden || e.side === side).map(e => ({ ...e }))
    })) : [];
    const motionEvents = ['move', 'play'].includes(r.phase) ? (r.motionEvents || []).map(e => ({
      ...e,
      units: e.units.filter(u => !u.hidden || u.side === side),
      effects: e.effects.filter(f => !f.hidden || f.side === side)
    })) : [];
    const pendingMove = r.phase === 'move' ? r.moveGroup?.find(m => m.u.side === side) : null;
    const movePreview = pendingMove ? {
      id: [r.round, r.turn, pendingMove.u.s].join(':'),
      units: [describeMove(pendingMove.u, pendingMove.cmd, pendingMove.reason)], effects: []
    } : null;
    return {
      code: r.code, side, phase: r.phase, round: r.round, turn: r.turn, serverNow: Date.now(), motionEvents, movePreview,
      players: r.players.map((v, i) => ({
        score: v.score, done: v.done, connected: true,
        ...(i === side ? { team: v.team, skills: v.skills, offers: v.offers, picks: v.picks, deadline: v.deadline } : {})
      })),
      units: filterUnits(r.units).map(u => u.alive || u.side === side ? u : { ...u, x: null, y: null }),
      graves: alive(r).some(u => u.side === side && u.s === 1) ? r.units.filter(u => u.side === side && !u.alive && u.x !== null).map(u => ({ s: u.s, x: u.x, y: u.y })) : [],
      hold: r.hold || null, nextMove: r.phase === 'move' ? (r.moveActive?.[side] ?? null) : null,
      moveSpeed: r.phase === 'move' ? moveSpeed(r) : null,
      moveDeadline: r.phase === 'move' ? (p.deadline || other?.deadline || null) : null,
      speedOrder: r.phase === 'move' ? [...new Set(alive(r).map(u => u.s))]
        .sort((a, b) => r.reverse ? a - b : b - a).map(speed => ({
          speed, sides: [0, 1].filter(side => alive(r).some(u => u.s === speed && u.side === side)),
          done: [0, 1].filter(side => !r.moveLists[side].includes(speed))
        })) : [],
      unplaced: unplaced(r, side).map(u => u.s), pending: !!r.pending[side], reverse: r.reverse,
      jokerActivation: r.jokerActivation ? copy(r.jokerActivation) : null,
      frames, playStart: r.playStart, playMs: r.playMs, outcome: r.outcome,
      holdCount: r.holdCount || 0, contested: !!r.contested, notes: r.notes[side].slice(-3)
    };
  }

  return { createRoom, joinRoom, action, view, tick };
})();

const assets = {"app.js": "aW1wb3J0IHsgaGVyb2VzLCBpZHMsIGRpc3RhbmNlLCBiYXNlQXRrLCB0b3RhbEF0aywgcmFuZ2VPZiB9IGZyb20gJy4vZGF0YS5qcyc7CmltcG9ydCB7IHNwcml0ZSwgc2NlbmUgfSBmcm9tICcuL2FydC5qcyc7CmltcG9ydCB7IGJvYXJkLCBib2FyZENlbGwsIHVuaXRTaG93biB9IGZyb20gJy4vYmF0dGxlLWFydC5qcyc7CmltcG9ydCB7IHN5bmNNb3Rpb24sIG1vdGlvbkZyYW1lLCBtb3Rpb25CdXN5LCByZXNldE1vdGlvbiB9IGZyb20gJy4vbW92ZW1lbnQuanMnOwppbXBvcnQgeyBjcmVhdGVDb3VudGRvd24gfSBmcm9tICcuL2NvdW50ZG93bi5qcyc7Cgpjb25zdCBhcHA9ZG9jdW1lbnQucXVlcnlTZWxlY3RvcignI2FwcCcpLHRvYXN0PWRvY3VtZW50LnF1ZXJ5U2VsZWN0b3IoJyN0b2FzdCcpOwpjb25zdCBjb3VudGRvd249Y3JlYXRlQ291bnRkb3duKCk7CmxldCBzY3JlZW49J2hvbWUnLHN0YXRlPW51bGwsc2Vzc2lvbj1udWxsLHNlbGVjdGVkPVtdLHBsYWNlSGVybz1udWxsLHRlbGU9ZmFsc2UsY2hvb3NpbmdBdWdtZW50PWZhbHNlOwpsZXQgc2lnbmF0dXJlPScnLG9mZnNldD0wLGRyYWc9bnVsbCxob3Zlcj1udWxsLGJ1c3k9ZmFsc2UsbW9kYWw9bnVsbCxtb2RhbFNpZGU9bnVsbCx0b2FzdFRpbWVyPTAscG9sbGluZz1mYWxzZSx0aXBUaW1lcj0wOwpsZXQgdHVybk5vdGljZT0nJyxub3RpY2VUaW1lcj0wLHNjcmVlbk1vdGlvbj0nJyxnYXVnZUtleT0nJyxqb2tlck5vdGljZUtleT0nJyxqb2tlclRpbWVyPTA7CnRyeXtzZXNzaW9uPUpTT04ucGFyc2Uoc2Vzc2lvblN0b3JhZ2UuZ2V0SXRlbSgncGl4ZWwtYXJlbmEtc2Vzc2lvbicpfHwnbnVsbCcpO31jYXRjaHt9CmNvbnN0IGVzYz1zPT5TdHJpbmcocz8/JycpLnJlcGxhY2UoL1smPD4iJ10vZyxjPT4oeycmJzonJmFtcDsnLCc8JzonJmx0OycsJz4nOicmZ3Q7JywnIic6JyZxdW90OycsIiciOicmIzM5Oyd9W2NdKSk7CmNvbnN0IGJ0bj0obGFiZWwsYWN0LGV4dHJhPScnLGNscz0nJyk9Pic8YnV0dG9uIGNsYXNzPSJnYW1lLWJ0biAnK2NscysnIiBkYXRhLWFjdD0iJythY3QrJyIgJytleHRyYSsnPicrbGFiZWwrJzwvYnV0dG9uPic7CmNvbnN0IHBpYz0ocyxjbHM9J3BvcnRyYWl0Jyk9Pic8Y2FudmFzIGNsYXNzPSInK2NscysnIiB3aWR0aD0iNDAiIGhlaWdodD0iNDAiIGRhdGEtc3ByaXRlPSInK3MrJyIgYXJpYS1oaWRkZW49InRydWUiPjwvY2FudmFzPic7CmZ1bmN0aW9uIHRlbGwocyl7dG9hc3QudGV4dENvbnRlbnQ9czt0b2FzdC5jbGFzc0xpc3QuYWRkKCdzaG93Jyk7Y2xlYXJUaW1lb3V0KHRvYXN0VGltZXIpO3RvYXN0VGltZXI9c2V0VGltZW91dCgoKT0+dG9hc3QuY2xhc3NMaXN0LnJlbW92ZSgnc2hvdycpLDMyMDApO30KZnVuY3Rpb24gcGFpbnRTcHJpdGVzKCl7CiAgZG9jdW1lbnQucXVlcnlTZWxlY3RvckFsbCgnW2RhdGEtc3ByaXRlXScpLmZvckVhY2goYz0+e2xldCBjdHg9Yy5nZXRDb250ZXh0KCcyZCcpO2N0eC5pbWFnZVNtb290aGluZ0VuYWJsZWQ9ZmFsc2U7Y3R4LmNsZWFyUmVjdCgwLDAsNDAsNDApO2N0eC5kcmF3SW1hZ2Uoc3ByaXRlKCtjLmRhdGFzZXQuc3ByaXRlKSwwLDAsNDAsNDApO30pOwp9CmZ1bmN0aW9uIGNsZWFyTGlmdCgpewogIGRvY3VtZW50LnF1ZXJ5U2VsZWN0b3IoJy5saWZ0ZWQtaGVybycpPy5yZW1vdmUoKTsKICBpZihkcmFnPy5raW5kPT09J21vdmUnKWRyYWc9bnVsbDsKfQpmdW5jdGlvbiBnbyhzKXtjbGVhckxpZnQoKTtjbGVhck5vdGljZSgpO2NsZWFySm9rZXJOb3RpY2UoKTtqb2tlck5vdGljZUtleT0nJztyZXNldE1vdGlvbigpO3NjcmVlbj1zO21vZGFsPW51bGw7c2lnbmF0dXJlPScnO3JlbmRlcigpO2lmKHM9PT0ncm9vbXMnKXJlZnJlc2hSb29tcygpO30KZnVuY3Rpb24gaGVhZGluZyhraWNrZXIsdGl0bGUsc3ViPScnKXsKICByZXR1cm4gJzxkaXYgY2xhc3M9InBhZ2UtaGVhZGluZyI+PHNwYW4gY2xhc3M9ImV5ZWJyb3ciPicra2lja2VyKyc8L3NwYW4+PGgxPicrdGl0bGUrJzwvaDE+Jysoc3ViPyc8cD4nK3N1YisnPC9wPic6JycpKyc8L2Rpdj4nOwp9CmZ1bmN0aW9uIGhlcm9DYXJkKHMsbW9kZT0nY29kZXgnKXsKICBjb25zdCBoPWhlcm9lc1tzXSxhY3RpdmU9c2VsZWN0ZWQuaW5jbHVkZXMocyk7CiAgcmV0dXJuICc8YnV0dG9uIGNsYXNzPSJoZXJvLWNhcmQgJysoYWN0aXZlPydzZWxlY3RlZCc6JycpKyciIGRhdGEtYWN0PSInKyhtb2RlPT09J3RlYW0nPydwaWNrJzonZGV0YWlsJykrJyIgZGF0YS1pZD0iJytzKyciIHN0eWxlPSItLWhlcm86JytoLmNvbG9yKyciPicrCiAgICAnPHNwYW4gY2xhc3M9ImNhcmQtYXJ0Ij4nK3BpYyhzKSsnPC9zcGFuPjxzcGFuIGNsYXNzPSJoZXJvLW5hbWUiPicraC5uYW1lKyc8L3NwYW4+PHNwYW4gY2xhc3M9Imhlcm8tbWV0YSI+JytoLnJvbGUrJyDCtyDsho3rj4QgJytzKyc8L3NwYW4+JysKICAgIChtb2RlPT09J3RlYW0nPyc8c3BhbiBjbGFzcz0icGljay10YWciPicrKGFjdGl2ZT8n7ISg7YOd65CoJzonKycpKyc8L3NwYW4+JzonJykrJzwvYnV0dG9uPic7Cn0KZnVuY3Rpb24gaG9tZSgpewogIHJldHVybiAobG9jYXRpb24ucHJvdG9jb2w9PT0nZmlsZTonPyc8c2VjdGlvbiBjbGFzcz0icGFuZWwiPjxwPuyEnOuyhCDrqqjrk5zroZwg7ZSM66CI7J207ZWY66Ck66m0IFBpeGVsIEFyZW5hIO2PtOuNlOydmCDsi5zsnpEuY21k66W8IOyLpO2Wie2VmOqzoCDruIzrnbzsmrDsoIDsl5DshJwgbG9jYWxob3N0OjMwMDDsnYQg7Jes7IS47JqULjwvcD48L3NlY3Rpb24+JzonJykrCiAgICAnPHNlY3Rpb24gY2xhc3M9Imhlcm8tcGFuZWwiPjxjYW52YXMgaWQ9InNjZW5lIiB3aWR0aD0iNDAwIiBoZWlnaHQ9IjE5MCIgYXJpYS1oaWRkZW49InRydWUiPjwvY2FudmFzPicrCiAgICAnPGRpdiBjbGFzcz0iaGVyby1vdmVybGF5Ij48c3BhbiBjbGFzcz0iZXllYnJvdyI+VFVSTiBCQVNFRCDCtyAyIFBMQVlFUlM8L3NwYW4+PGgxPlBJWEVMIDxlbT5BUkVOQTwvZW0+PC9oMT48cD7rsLDsuZjrpbwg7J296rOgLCDqsbDsoJDsnYQg7LCo7KeA7ZWY6528LjwvcD48L2Rpdj48L3NlY3Rpb24+JysKICAgICc8c2VjdGlvbiBjbGFzcz0iaG9tZS1tZW51Ij4nK2J0bign4pa2ICZuYnNwOyDqsozsnoQg7Iuc7J6RJywncm9vbXMnLCcnLCdwcmltYXJ5IGxhcmdlJykrCiAgICAoc2Vzc2lvbj9idG4oJ+ynhO2WiSDspJHsnbgg67Cp7Jy866GcIOuPjOyVhOqwgOq4sCcsJ3Jlc3VtZScsJycsJ3dpZGUnKTonJykrCiAgICAnPGRpdiBjbGFzcz0ibWVudS1ncmlkIj4nK2J0bign4pamICZuYnNwOyDsupDrpq3thLAg64+E6rCQJywnY29kZXgnKStidG4oJ+KJoSAmbmJzcDsg6rKM7J6EIOq3nOy5mScsJ3J1bGVzJykrJzwvZGl2Pjwvc2VjdGlvbj4nOwp9CmZ1bmN0aW9uIHJvb21zKCl7CiAgcmV0dXJuIGhlYWRpbmcoJ01VTFRJUExBWUVSJywn6rKM7J6E67CpJywn6rO16rCc67Cp7J2EIOqzoOultOqxsOuCmCA27J6Q66asIOy9lOuTnOuhnCDsnoXsnqXtlbTsmpQuJykrCiAgICAnPHNlY3Rpb24gY2xhc3M9InBhbmVsIHN0YWNrIj4nK2J0bign77yLIOqzteqwnOuwqSDrp4zrk6TquLAnLCdjcmVhdGUtcHVibGljJywnJywncHJpbWFyeSB3aWRlJykrCiAgICBidG4oJ+u5hOqzteqwnOuwqSDrp4zrk6TquLAnLCdjcmVhdGUtcHJpdmF0ZScsJycsJ3dpZGUnKSsKICAgICc8ZGl2IGNsYXNzPSJkaXZpZGVyIj48c3Bhbj7svZTrk5zroZwg7J6F7J6lPC9zcGFuPjwvZGl2PicrCiAgICAnPGZvcm0gaWQ9ImpvaW4tZm9ybSIgY2xhc3M9InN0YWNrIj48aW5wdXQgbmFtZT0iY29kZSIgaW5wdXRtb2RlPSJudW1lcmljIiBwYXR0ZXJuPSJbMC05XXs2fSIgbWF4bGVuZ3RoPSI2IiByZXF1aXJlZCBwbGFjZWhvbGRlcj0iNuyekOumrCDrsKkg7L2U65OcIiBhcmlhLWxhYmVsPSLrsKkg7L2U65OcIj4nKwogICAgJzxidXR0b24gY2xhc3M9ImdhbWUtYnRuIHdpZGUiIHR5cGU9InN1Ym1pdCI+7J6F7J6l7ZWY6riwPC9idXR0b24+PC9mb3JtPjwvc2VjdGlvbj4nKwogICAgJzxzZWN0aW9uIGNsYXNzPSJwYW5lbCBzdGFjayI+PGgyPuqzteqwnOuwqSDrqqnroZ08L2gyPjxkaXYgaWQ9InJvb20tbGlzdCI+67aI65+s7Jik64qUIOykkeKApjwvZGl2PicrCiAgICBidG4oJ+uqqeuhnSDsg4jroZzqs6DsuagnLCdyZWZyZXNoLXJvb21zJywnJywnd2lkZScpKyc8L3NlY3Rpb24+JytidG4oJ+KGkCDrqZTsnbjsnLzroZwnLCdob21lJywnJywncXVpZXQnKTsKfQpmdW5jdGlvbiBjb2RleCgpewogIHJldHVybiBoZWFkaW5nKCdIRVJPIEFSQ0hJVkUnLCfsupDrpq3thLAg64+E6rCQJywn7LqQ66at7YSw66W8IOyEoO2Dne2VmOuptCDriqXroKXqs7wg7Yyo7Iuc67iM66W8IO2ZleyduO2VoCDsiJgg7J6I7Ja0LicpKwogICAgJzxkaXYgY2xhc3M9Imhlcm8tZ3JpZCI+JytpZHMubWFwKHM9Pmhlcm9DYXJkKHMpKS5qb2luKCcnKSsnPC9kaXY+JytidG4oJ+KGkCDrqZTsnbjsnLzroZwnLCdob21lJywnJywncXVpZXQnKTsKfQpmdW5jdGlvbiBydWxlcygpewogIHJldHVybiBoZWFkaW5nKCdGSUVMRCBNQU5VQUwnLCfqsozsnoQg6rec7LmZJykrJzxzZWN0aW9uIGNsYXNzPSJwYW5lbCBydWxlcyI+JysKICAgICc8aDI+7Iq566asIOyhsOqxtDwvaDI+PHA+7IOB64yA6rCAIOyghOupuO2VmOqxsOuCmCDqsJnsnYAg7LqQ66at7YSw6rCAIOykkeyVmSAzw5czIOqxsOygkOydhCAz7YS0IOyXsOyGjSDsoJDroLntlZjrqbQgMeygkOydhCDslrvslrQuIOyWkSDtjIDsnbQg7ZWo6ruYIOyeiOycvOuptCDsoJDroLkg7KeE7ZaJ7J20IOy0iOq4sO2ZlOuPvC4g66i87KCAIDLsoJDsnYQg7Ja77Jy866m0IOyKueumrO2VtC4g64+Z7IucIOyghOupuOydgCDslpHsqr0g66qo65GQIDDsoJDsnbTslbwuPC9wPicrCiAgICAnPGgyPu2MgCDqtazshLE8L2gyPjxwPuy1nOuMgCAz66qFLCDsiqTtlLzrk5wg7ZWp6rOEIDkg7J207ZWY66GcIOyEoO2Dne2VtC4g7JaR7Kq97J2AIOuwsOy5mO2VoCDrlYwg7LqQ66at7YSw66W8IO2VnCDrqoXslKkg64+Z7Iuc7JeQIOqzteqwnO2VtC48L3A+JysKICAgICc8aDI+7KCE7YisPC9oMj48cD7slpEg7YyAIOyghOyytOydmCDsiqTtlLzrk5wg7Iic7ISc64yA66GcIOy6kOumre2EsOulvCDrgYzslrQg7J2064+Z7ZW0LiDqsJnsnYAg7Iqk7ZS865Oc64qUIOuPmeyLnOyXkCDshKDtg53tlbQuIDIw7LSI6rCAIOyngOuCmOuptCDqsIDriqXtlZwg7Lm4IOykkSDqsbDsoJDsl5Ag6rCA6rmM7Jq0IOqzs+ycvOuhnCDsnpDrj5kg7J2064+Z7ZW0LiDrqqjrk6Ag7J2064+Z7J20IOuBneuCmOuptCDsiqTtlLzrk5wg7Iic7ISc64yA66GcIOyekOuPmSDqs7XqsqntlbQuPC9wPicrCiAgICAnPGgyPu2EtCDsoJztlZw8L2gyPjxwPjMw7YS0IOyViOyXkCDrgZ3rgpjsp4Ag7JWK7Jy866m0IOqxsOygkOyXkCDsnojripQg7JWE6rWwIOyImCwg7IOd7KG0IOyduOybkCwg64Ko7J2AIOyytOugpeqzvCDrsKnslrTroKUg7ZWp6rOEIOyInOycvOuhnCDtjJDsoJXtlbQuIOuqqOuRkCDqsJnsnLzrqbQg7JaR7Kq9IOuqqOuRkCAw7KCQ7J207JW8LjwvcD4nKwogICAgJzxoMj7spp3qsJU8L2gyPjxwPuudvOyatOuTnCDsi5zsnpHsl5Ag7Yyo7Iuc67iMIO2VmOuCmOulvCDshKDtg53tlbQuIOyngeyghCDrnbzsmrTrk5zsl5Ag7KCQ7IiY66W8IOyWu+yngCDrqrvtlojri6TrqbQg7ZWY64KYIOuNlCDshKDtg53tlaAg7IiYIOyeiOyWtC48L3A+PC9zZWN0aW9uPicrCiAgICBidG4oJ+KGkCDrqZTsnbjsnLzroZwnLCdob21lJywnJywncXVpZXQnKTsKfQpmdW5jdGlvbiBnYW1lKCl7CiAgaWYoIXN0YXRlKXJldHVybiByb29tcygpOwogIGNvbnN0IHM9c3RhdGUsbWU9cy5wbGF5ZXJzW3Muc2lkZV0sb3A9cy5wbGF5ZXJzWzEtcy5zaWRlXSxwaD1zLnBoYXNlOwogIGNvbnN0IHN0YXR1cz0nPGRpdiBjbGFzcz0ic3RhdHVzYmFyIj48c3Bhbj7rsKkgPGI+Jytlc2Mocy5jb2RlKSsnPC9iPjwvc3Bhbj48c3Bhbj7rnbzsmrTrk5wgPGI+JytzLnJvdW5kKyc8L2I+PC9zcGFuPjxzcGFuPuygkOyImCA8Yj4nK21lLnNjb3JlKycgOiAnKyhvcD8uc2NvcmV8fDApKyc8L2I+PC9zcGFuPjwvZGl2Pic7CiAgaWYocGg9PT0nbG9iYnknKXJldHVybiBoZWFkaW5nKCdST09NIExPQkJZJywn64yA6riw7IukJywn7Lmc6rWs7JeQ6rKMIOuwqSDsvZTrk5zrpbwg7JWM66Ck7KSYLicpKwogICAgJzxzZWN0aW9uIGNsYXNzPSJwYW5lbCBzdGFjayI+PGRpdiBjbGFzcz0icm9vbS1jb2RlIj4nK2VzYyhzLmNvZGUpKyc8L2Rpdj4nK2J0bign67CpIOy9lOuTnCDqs7XsnKAnLCdzaGFyZS1jb2RlJywnJywncHJpbWFyeSB3aWRlJykrCiAgICAnPGRpdiBjbGFzcz0id2FpdGluZyI+4pePIOyDgeuMgCDsnoXsnqXsnYQg6riw64uk66as64qUIOykkTwvZGl2Pjwvc2VjdGlvbj4nK2J0bign67CpIOuCmOqwgOq4sCcsJ2xlYXZlJywnJywncXVpZXQnKTsKICBpZihwaD09PSd0ZWFtJyl7CiAgICBjb25zdCBzdW09c2VsZWN0ZWQucmVkdWNlKChhLGIpPT5hK2IsMCk7CiAgICByZXR1cm4gc3RhdHVzK2hlYWRpbmcoJ1RFQU0gU0VMRUNUJywn7YyAIOyEoO2DnScsJ+y1nOuMgCAz66qFLCDsiqTtlLzrk5wg7ZWp6rOEIDkg7J207ZWY66GcIOq1rOyEse2VtC4nKSsKICAgICAgKG1lLmRvbmU/JzxzZWN0aW9uIGNsYXNzPSJwYW5lbCB3YWl0aW5nIj7sg4HrjIDqsIAg7YyA7J2EIOyEoO2Dne2VmOqzoCDsnojslrTsmpQuPC9zZWN0aW9uPic6CiAgICAgICc8ZGl2IGNsYXNzPSJ0ZWFtLW1ldGVyIj48c3Ryb25nPuyKpO2UvOuTnCAnK3N1bSsnIC8gOTwvc3Ryb25nPjxzcGFuPuyduOybkCAnK3NlbGVjdGVkLmxlbmd0aCsnIC8gMzwvc3Bhbj48L2Rpdj4nKwogICAgICAnPGRpdiBjbGFzcz0iaGVyby1ncmlkIj4nK2lkcy5tYXAoaWQ9Pmhlcm9DYXJkKGlkLCd0ZWFtJykpLmpvaW4oJycpKyc8L2Rpdj4nKwogICAgICAnPHNlY3Rpb24gY2xhc3M9InBhbmVsIj48aDI+64K0IO2MgDwvaDI+PGRpdiBjbGFzcz0idGVhbS1zbG90cyI+JytbMCwxLDJdLm1hcChpPT5zZWxlY3RlZFtpXT8nPHNwYW4+JytoZXJvZXNbc2VsZWN0ZWRbaV1dLm5hbWUrJzwvc3Bhbj4nOic8c3BhbiBjbGFzcz0iZW1wdHkiPuu5iOy5uDwvc3Bhbj4nKS5qb2luKCcnKSsnPC9kaXY+JysKICAgICAgYnRuKCfshKDtg50g7JmE66OMJywnc3VibWl0LXRlYW0nLHNlbGVjdGVkLmxlbmd0aD8nJzonZGlzYWJsZWQnLCdwcmltYXJ5IHdpZGUnKSsnPC9zZWN0aW9uPicpOwogIH0KICBpZihwaD09PSdhdWdtZW50Jyl7CiAgICByZXR1cm4gc3RhdHVzK2hlYWRpbmcoJ0FVR01FTlQnLCfspp3qsJUg7ISg7YOdJywn7ISg7YOd7ZWcIO2MqOyLnOu4jOuKlCDri6TsnYwg65287Jq065Oc7JeQ64+EIOycoOyngOuPvC4nKSsKICAgICAgKG1lLmRvbmU/JzxzZWN0aW9uIGNsYXNzPSJwYW5lbCB3YWl0aW5nIj7sg4HrjIDsnZgg7Kad6rCVIOyEoO2DneydhCDquLDri6TroKTsmpQuPC9zZWN0aW9uPic6CiAgICAgICc8ZGl2IGNsYXNzPSJ0aW1lciIgZGF0YS1kZWFkbGluZT4yMOy0iDwvZGl2PjxkaXYgY2xhc3M9ImF1Z21lbnQtZ3JpZCI+JyttZS5vZmZlcnMubWFwKChvLGkpPT4KICAgICAgICAnPGJ1dHRvbiBjbGFzcz0iYXVnbWVudC1jYXJkIiBkYXRhLWFjdD0iYXVnbWVudCIgZGF0YS1pbmRleD0iJytpKyciIHN0eWxlPSItLWhlcm86JytoZXJvZXNbby5zXS5jb2xvcisnIj48c3BhbiBjbGFzcz0iYXVnbWVudC1hcnQiPicrcGljKG8ucykrCiAgICAgICAgJzwvc3Bhbj4nKwogICAgICAgICc8c3BhbiBjbGFzcz0iaGVyby1tZXRhIj4nK2hlcm9lc1tvLnNdLm5hbWUrJzwvc3Bhbj48c3Ryb25nPicraGVyb2VzW28uc10uc2tpbGxzW28uaV1bMF0rJzwvc3Bhbj48c3BhbiBjbGFzcz0iYXVnbWVudC1kZXNjcmlwdGlvbiI+J2hlcm9lc1tvLnNdLnNraWxsc1tvLmldWzFdKyc8L3NwYW4+PGI+7ISg7YOdPC9iPjwvYnV0dG9uPicpLmpvaW4oJycpKyc8L2Rpdj4nOwogIH0CiAgaWYocGg9PT0ncmVzdWx0J3x8cGg9PT0nZW5kJyl7CiAgICBjb25zdCB3aW5uZXI9cy5vdXRjb21lPy53aW5uZXI7CiAgICBjb25zdCB0aXRsZT1waD09PSdlbmQnPyhtZS5zY29yZT49Mj8n7LWc7KKFIOyKueumrCEnOifstZzsooUg7Yyo67CwJyk6d2lubmVyPT09LTE/J+ustOyKueu2gCc6d2lubmVyPT09cy5zaWRlPyfrnbzsmrTrk5wg7Iq566asISc6J+udvOyatOuTnCDtjKjrsLAnOwogICAgcmV0dXJuIHN0YXR1cytoZWFkaW5nKHBoPT09J2VuZCc/J01BVENIIFJFU1VMVCc6J1JPVU5EIFJFU1VMVCcsdGl0bGUpKwogICAgICAnPHNlY3Rpb24gY2xhc3M9InBhbmVsIHJlc3VsdC1wYW5lbCI+PHN0cm9uZz4nK21lLnNjb3JlKycgOiAnK29wLnNjb3JlKyc8L3N0cm9uZz48cD4nK2VzYyhzLm91dGNvbWU/LnJlYXNvbnx8JycpKyc8L3A+JysKICAgICAgKHBoPT09J2VuZCc/YnRuKCfrqZTsnbjsnLzroZwnLCdsZWF2ZScsJycsJ3ByaW1hcnkgd2lkZScpOic8cCBjbGFzcz0id2FpdGluZyI+64uk7J2MIOudvOyatOuTnOulvCDspIDruYTtlZjqs6Ag7J6I7Ja07JqULjwvcD4nKSsnPC9zZWN0aW9uPic7CiAgfQogIHJldHVybiBiYXR0bGUoc3RhdHVzLG1lKTsKfQpmdW5jdGlvbiBnZXRVbml0KHMsc2lkZT1zdGF0ZT8uc2lkZSl7cmV0dXJuIHN0YXRlPy51bml0cy5maW5kKHU9PnUucz09PXMmJnUuc2lkZT09PXNpZGUpO30KZnVuY3Rpb24gbGVnYWxDZWxscyh1LHRlbGVwb3J0PWZhbHNlKXsKICBpZighdXx8dS54PT09bnVsbHx8IXUuYWxpdmUpcmV0dXJuIFtdOwogIGxldCBvdXQ9W107CiAgY29uc3Qgb2NjdXBpZWQ9KHgseSk9PnN0YXRlLnVuaXRzLnNvbWUodj0+di5hbGl2ZSYmdiE9PXUmJnYueD09PXgmJnYueT09PXkpOwogIGNvbnN0IGRpcnM9dS5zPT09MXx8dS5zPT09Mz9bWzEsMV0sWzEsLTFdLFstMSwxXSxbLTEsLTFdXTp1LnM9PT01P1tbMSwwXSxbLTEsMF0sWzAsMV0sWzAsLTFdLFsxLDFdLFsxLC0xXSxbLTEsMV0sWy0xLC0xXV06W1sxLDBdLFstMSwwXSxbMCwxXSxbMCwtMV1dOwogIGZvcihjb25zdCBbZHgsZHldIG9mIGRpcnMpZm9yKGxldCBuPTE7bjw9aGVyb2VzW3Uuc10ubW92ZTtuKyspewogICAgY29uc3QgeD11LngrZHgqbix5PXUueStkeSpuOwogICAgaWYoeDwwfHx4Pj05fHx5PDB8fHk+PTl8fG9jY3VwaWVkKHgseSkpYnJlYWs7CiAgICBvdXQucHVzaCh7eCx5fSk7CiAgfQogIHJldHVybiBvdXQ7Cn0KZnVuY3Rpb24gc3BlZWRHYXVnZSgpewogIGlmKCFbJ21vdmUnLCdwbGF5J10uaW5jbHVkZXMoc3RhdGUucGhhc2UpKXJldHVybiAnJzsKICByZXR1cm4gKHN0YXRlLnBoYXNlPT09J21vdmUnPyc8c2VjdGlvbiBjbGFzcz0ibW92ZS1jbG9jayIgaWQ9Im1vdmUtY2xvY2siIHJvbGU9InRpbWVyIj48ZGl2PjxzdHJvbmcgY2xhc3M9ImNsb2NrLW93bmVyIj48L3N0cm9uZz48YiBjbGFzcz0iY2xvY2stc2Vjb25kcyI+MjDstIg8L2I+PC9kaXY+PGRpdiBjbGFzcz0iY2xvY2stdHJhY2siPjxpIGNsYXNzPSJjbG9jay1maWxsIj48L2k+PC9kaXY+PC9zZWN0aW9uPic6JycpKwogICAgJzxzZWN0aW9uIGNsYXNzPSJzcGVlZC1wYW5lbCcrKHN0YXRlLnJldmVyc2U/JyBqb2tlci1hY3RpdmUnOicnKSsnIiBhcmlhLWxhYmVsPSLsiqTtlLzrk5wg7Iic7IScIj4nKwogICAgKHN0YXRlLnJldmVyc2U/JzxkaXYgY2xhc3M9Impva2VyLWJhbm5lciI+PHNwYW4gY2xhc3M9Impva2VyLXN5bWJvbCIgYXJpYS1oaWRkZW49InRydWUiPuKYhTwvc3Bhbj4nKwogICAgICAnPGRpdj48c3Ryb25nPuyhsOy7pCDrsJzrj5kg7KSRPC9zdHJvbmc+PHNtYWxsPicram9rZXJPd25lcihzdGF0ZSkrJyDCtyDthLQgJysoc3RhdGUuam9rZXJBY3RpdmF0aW9uPy50dXJuPz8nLScpKyfsl5Ag67Cc64+ZIMK3IOudvOyatOuTnCDsooXro4zquYzsp4A8L3NtYWxsPjwvZGl2PicrCiAgICAgICc8Yj4xIOKGkiAyIOKGkiAzIOKGkiA0IOKGkiA1PC9iPjwvZGl2Pic6JycpKwogICAgY2FyZExpbmUoKSsnPGRpdiBjbGFzcz0ic3BlZWQtaGVhZGluZyI+PHN0cm9uZyBpZD0ic3BlZWQtY2FwdGlvbiI+7Iqk7ZS865OcIOyInOyEnDwvc3Ryb25nPjxzcGFuIGlkPSJzcGVlZC1vd25lciI+PC9zcGFuPjwvZGl2PicrCiAgICAnPGRpdiBjbGFzcz0ic3BlZWQtdHJhY2siPjxkaXYgY2xhc3M9InNwZWVkLWZpbGwiPjwvZGl2PjwvZGl2PicrCiAgICAnPGRpdiBjbGFzcz0ic3BlZWQtc3RlcHMiPicrKHN0YXRlLnJldmVyc2U/WzEsMiwzLDQsNV06WzUsNCwzLDIsMV0pLm1hcChuPT4KICAgICAgJzxkaXYgY2xhc3M9InNwZWVkLXN0ZXAiIGRhdGEtc3BlZWQ9IicrbisnIj48Yj4nK24rJzwvYj48c21hbGw+PC9zbWFsbD48L2Rpdj4nKS5qb2luKCcnKSsKICAgICc8L2Rpdj48L3NlY3Rpb24+JzsKfQpmdW5jdGlvbiBqb2tlck93bmVyKHMpewogIGNvbnN0IHNpZGVzPXMuam9rZXJBY3RpdmF0aW9uPy5zaWRlc3x8W107CiAgcmV0dXJuIHNpZGVzLmxlbmd0aD4xPyfslpEg7YyAIOuPhOuwleq+vCc6c2lkZXMuaW5jbHVkZXMocy5zaWRlKT8n64K0IOuPhOuwleq+vCc6J+yDgeuMgCDrj4TrsJXqvrwnOwp9CmZ1bmN0aW9uIGNsZWFySm9rZXJOb3RpY2UoKXsKICBjbGVhclRpbWVvdXQob2tlclRpbWVyKTtkb2N1bWVudC5xdWVyeVNlbGVjdG9yKCcub2tlci1ub3RpY2UnKT8ucmVtb3ZlKCk7Cn0KZnVuY3Rpb24gYW5ub3VuY2VKb2tlcihzKQogIGlmKCFzLnJldmVyc2V8fCFzLmpva2VyQWN0aXZhdGlvbnx8IVsnbW92ZScsJ3BsYXknXS5pbmNsdWRlcyhzLnBoYXNlKSlyZXR1cm47CiAgY29uc3Qga2V5PVtzLmNvZGUscy5yb3VuZCxzLmpva2VyQWN0aXZhdGlvbi50dXJuXS5qb2luKCc6Jyk7CiAgaWYoa2V5PT09am9rZXJOb3RpY2VLZXkpcmV0dXJuOwogIGpva2VyTm90aWNlS2V5PWtleTtjbGVhckpva2VyTm90aWNlKCk7CiAgY29uc3QgZWw9ZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7ZWwuY2xhc3NOYW1lPSdqb2tlci1ub3RpY2UnO2VsLnNldEF0dHJpYnV0ZSgncm9sZScsJ3N0YXR1cycpOwogIGVsLmlubmVySFRNTD0nPHNwYW4gY2xhc3M9Impva2VyLW5vdGljZS1jYXJkIiBhcmlhLWhpZGRlbj0idHJ1ZSI+4piFPC9zcGFuPjxkaXY+PHN0cm9uZz7sobDsu6Qg67Cc64+ZITwvc3Ryb25nPicrCiAgICAnPHNtYWxsPicram9rZXJPd25lcihzKSsnIMK3IOyKpO2UvOuTnCDsiJzshJwgMSDihpIgMiDihpIgMyDihpIgNCDihpIgNTwvc21hbGw+PC9kaXY+JzsKICBkb2N1bWVudC5ib2R5LmFwcGVuZChlbCk7CiAgam9rZXJUaW1lcj1zZXRUaW1lb3V0KCgpPT5lbC5yZW1vdmUoKSw0MjAwKTsKfQpmdW5jdGlvbiB1cGRhdGVHYXVnZSgpewogIGNvbnN0IHBhbmVsPWRvY3VtZW50LnF1ZXJ5U2VsZWN0b3IoJy5zcGVlZC1wYW5lbCcpO2lmKCFwYW5lbHx8IXN0YXRlKXJldHVybjsKICBjb25zdCBvcmRlcj1zdGF0ZS5yZXZlcnNlP1sxLDIsMyw0LDVdOls1LDQsMywyLDFdOwogIGxldCBzcGVlZD1zdGF0ZS5tb3ZlU3BlZWQsc2lkZXM9W10sc3RhZ2U9J21vdmUnLGZyYWN0aW9uPTAsZW50cmllcz1zdGF0ZS5zcGVlZE9yZGVyfHxbXTsKICBpZihzdGF0ZS5waGFzZT09PSdtb3ZlJyl7CiAgICBjb25zdCBlbnRyeT1lbnRyaWVzLmZpbmQoZT0+ZS5zcGVlZD09PXNwZWVkKTsKICAgIHNpZGVzPShlbnRyeT8uc2lkZXN8fFtdKS5maWx0ZXIocz0+IWVudHJ5LmRvbmUuaW5jbHVkZXMocykpOwogIH1lbHNlIGlmKHN0YXRlLnBoYXNlPT09J3BsYXknKXsKICAgIGxldCBlbGFwc2VkPU1hdGgubWF4KDAsRGF0ZS5ub3coKStvZmZzZXQtc3RhdGUucGxheVN0YXJ0KSxmcmFtZT1udWxsOwogICAgZm9yKGNvbnN0IGYgb2Ygc3RhdGUuZnJhbWVzfHxbXSl7ZnJhbWU9ZjtpZihlbGFwc2VkPGYubXMpYnJlYWs7ZWxhcHNlZC09Zi5tczt9CiAgICBzcGVlZD1mcmFtZT8uc3BlZWR8fG51bGw7c3RhZ2U9ZnJhbWU/LnN0YWdlfHwncmVhZHknO3NpZGVzPWZyYW1lPy5zaWRlc3x8W107CiAgICBmcmFjdGlvbj1mcmFtZT9NYXRoLm1pbigxLGVsYXBzZWQvZnJhbWUubXMpOjA7CiAgICBlbnRyaWVzPW9yZGVyLm1hcChuPT4oe3NwZWVkOm4sc2lkZXM6WzAsMV0uZmlsdGVyKHM9PihzdGF0ZS5mcmFtZXN8fFtdKS5zb21lKGY9PmYuc3BlZWQ9PT1uJiZmLnNpZGVzPy5pbmNsdWRlcyhzKSkpLGRvbmU6W119KSk7CiAgfQogIGNvbnN0IG93bj1zaWRlcy5pbmNsdWRlcyhzdGF0ZS5zaWRlKSxlbmVteT1zaWRlcy5pbmNsdWRlcygxLXN0YXRlLnNpZGUpOwogIGNvbnN0IGtleT1KU09OLnN0cmluZ2lmeShbc3BlZWQsc2lkZXMsc3RhZ2UsZW50cmllcyxzdGF0ZS5zaWRlXSk7CiAgaWYoa2V5IT09Z2F1Z2VLZXkpewogICAgZ2F1Z2VLZXk9a2V5OwogICAgcGFuZWwucXVlcnlTZWxlY3RvcignI3NwZWVkLWNhcHRpb24nKS50ZXh0Q29udGVudD0oc3RhZ2U9PT0nYXR0YWNrJz8n6rO16rKpJzpzdGFnZT09PSdza2lsbCc/J+2MqOyLnOu4jCc6J+ydtOuPmScpKyhzcGVlZD8nIMK3IOyKpO2UvOuTnCAnK3NwZWVkOicnKTsKICAgIGNvbnN0IG93bmVyPXBhbmVsLnF1ZXJ5U2VsZWN0b3IoJyNzcGVlZC1vd25lcicpOwogICAgb3duZXIudGV4dENvbnRlbnQ9b3duJiZlbmVteT8n7JaR7Kq9IOuPmeyLnCc6b3duPyfrgrQg7LCo66GAJzplbmVteT8n7IOB64yAIOywqOuhgCc6J+yghO2IrCDsp4TtloknOwogICAgb3duZXIuY2xhc3NOYW1lPW93biYmZW5lbXk/J2JvdGgnOm93bj8nb3duJzplbmVteT8nZW5lbXknOicnOwogICAgcGFuZWwucXVlcnlTZWxlY3RvckFsbCgnLnNwZWVkLXN0ZXAnKS5mb3JFYWNoKGVsPT57CiAgICAgIGNvbnN0IG49K2VsLmRhdGFzZXQuc3BlZWQsZT1lbnRyaWVzLmZpbmQodj0+di5zcGVlZD09PW4pOwogICAgICBjb25zdCBtaW5lPWU/LnNpZGVzLmluY2x1ZGVzKHN0YXRlLnNpZGUpLHRoZWlycz1lPy5zaWRlcy5pbmNsdWRlcygxLXN0YXRlLnNpZGUpOwogICAgICBjb25zdCBjdXJyZW50PW49PT1zcGVlZCxkb25lPSEhZT8uc2lkZXMubGVuZ3RoJiZlLnNpZGVzLmV2ZXJ5KHM9PmUuZG9uZT8uaW5jbHVkZXMocykpOwogICAgICBlbC5jbGFzc05hbWU9J3NwZWVkLXN0ZXAnKyhjdXJyZW50PycgY3VycmVudCc6JycpKyhkb25lPycgcGFzdCc6JycpKyghbWluZSYmIXRoZWlycz8nIHVudXNlZCc6JycpKwogICAgICAgIChjdXJyZW50Pyhvd24mJmVuZW15PycgYm90aCc6b3duPycgb3duJzplbmVteT8nIGVuZW15JzonJyk6JycpOwogICAgICBlbC5xdWVyeVNlbGVjdG9yKCdzbWFsbCcpLnRleHRDb250ZW50PWN1cnJlbnQ/KG93biYmZW5lbXk/J+uPmeyLnCc6b3duPyfrgpgnOmVuZW15Pyfsg4HrjIAnOifsp4TtloknKTpkb25lPyfinJMnOicnOwogICAgfSk7CiAgfQogIGNvbnN0IGk9b3JkZXIuaW5kZXhPZihzcGVlZCk7CiAgY29uc3QgcHJvZ3Jlc3M9aTwwPzA6TWF0aC5taW4oMTAwLChpKyhzdGF0ZS5waGFzZT09PSdwbGF5Jz9mcmFjdGlvbjouMzUpKSoyMCk7CiAgcGFuZWwuc3R5bGUuc2V0UHJvcGVydHkoJy0tcHJvZ3Jlc3MnLHByb2dyZXNzKyclJyk7Cn0KZnVuY3Rpb24gY2xlYXJOb3RpY2UoKXsKICBjbGVhclRpbWVvdXQobm90aWNlVGltZXIpO2RvY3VtZW50LnF1ZXJ5U2VsZWN0b3IoJy50dXJuLW5vdGljZScpPy5yZW1vdmUoKTsKICBhcHAuaW5lcnQ9ZmFsc2U7dHVybk5vdGljZT0nJzsKfQpmdW5jdGlvbiBhbm5vdW5jZVR1cm4ocyl7CiAgaWYocy5waGFzZSE9PSdtb3ZlJ3x8IXMubW92ZVNwZWVkKXtjbGVhck5vdGljZSgpO3JldHVybjt9CiAgY29uc3Qga2V5PVtzLnJvdW5kLHMudHVybixzLm1vdmVTcGVlZF0uam9pbignOicpOwogIGlmKGtleT09PXR1cm5Ob3RpY2UpcmV0dXJuOwogIGlmKG1vdGlvbkJ1c3koKSl7CiAgICBjbGVhclRpbWVvdXQobm90aWNlVGltZXIpO2RvY3VtZW50LnF1ZXJ5U2VsZWN0b3IoJy50dXJuLW5vdGljZScpPy5yZW1vdmUoKTthcHAuaW5lcnQ9ZmFsc2U7CiAgICBub3RpY2VUaW1lcj1zZXRUaW1lb3V0KCgpPT57aWYoc2NyZWVuPT09J2dhbWUnJiZzdGF0ZT8ucGhhc2U9PT0nbW92ZScpYW5ub3VuY2VUdXJuKHN0YXRlKTt9LDEwMCk7CiAgICByZXR1cm47CiAgfQogIGNsZWFyVGltZW91dChub3RpY2VUaW1lcik7ZG9jdW1lbnQucXVlcnlTZWxlY3RvcignLnR1cm4tbm90aWNlJyk/LnJlbW92ZSgpO3R1cm5Ob3RpY2U9a2V5OwogIGNvbnN0IGVudHJ5PXMuc3BlZWRPcmRlcj8uZmluZChlPT5lLnNwZWVkPT09cy5tb3ZlU3BlZWQpOwogIGNvbnN0IGJvdGg9ZW50cnk/LnNpZGVzLmxlbmd0aD09PTImJmVudHJ5LmRvbmUubGVuZ3RoPT09MDsKICBjb25zdCBtaW5lPSEhcy5uZXh0TW92ZTsKICBjb25zdCBlbD1kb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtlbC5jbGFzc05hbWU9J3R1cm4tbm90aWNlICcrKGJvdGg/J2JvdGgnOm1pbmU/J293bic6J2VuZW15Jyk7CiAgZWwuc2V0QXR0cmlidXRlKCdyb2xlJywnc3RhdHVzJyk7CiAgZWwuaW5uZXJIVE1MPSc8ZGl2PjxzbWFsbD7siqTtlLzrk5wgJytzLm1vdmVTcGVlZCsnPC9zbWFsbD48c3Ryb25nPicrKGJvdGg/J+uPmeyLnCDssKjroYAnOm1pbmU/J+uCtCDssKjroYAnOifsg4HrjIAg7LCo66GAJykrJzwvc3Ryb25nPjwvZGl2Pic7CiAgZG9jdW1lbnQuYm9keS5hcHBlbmQoZWwpO2FwcC5pbmVydD10cnVlOwogIGNvbnN0IG1zPW1hdGNoTWVkaWEoJyhwcmVmZXJzLXJlZHVjZWQtbW90aW5nOiByZWR1Y2UpJykubWF0Y2hlcz8xODA6MTI1MDsKICBub3RpY2VUaW1lcj1zZXRUaW1lb3V0KCgpPT57ZWwucmVtb3ZlKCk7YXBwLmluZXJ0PWZhbHNlO30sbXMpOwp9CmZ1bmN0aW9uIGRyYXdDYXJkQ2hvaWNlKGJ1dHRvbixpbmRleCl7CiAgY29uc3Qgb2ZmZXI9c3RhdGU/LnBsYXllcnNbc3RhdGUuc2lkZV0/Lm9mZmVycz8uW2luZGV4XTsKICBpZihvZmZlcj8ucyE9PTMpcmV0dXJuOwogIGNvbnN0IGZhbj1idXR0b24ucXVlcnlTZWxlY3RvcignLmNhcmQtZmFuJyk7aWYoIWZhbilyZXR1cm47CiAgZmFuLmNsYXNzTGlzdC5hZGQoJ3JldmVhbGluZycpOwogIGNvbnN0IGNhcmQ9ZmFuLnF1ZXJ5U2VsZWN0b3JBbGwoJ2knKVtvZmZlci5pXTsKICBjYXJkLnRleHRDb250ZW50PVsnSycsJ1EnLCfimIUnXVtvZmZlci5pXTtjYXJkLmNsYXNzTGlzdC5hZGQoJ2Nob3NlbicpOwp9CmZ1bmN0aW9uIGJhdHRsZShzdGF0dXMsbWUpewogIGNvbnN0IHBoPXN0YXRlLnBoYXNlOwogIGxldCBjb250cm9scz0nJzsKICBpZihwaD09PSdwbGFjZScpewogICAgaWYoIW1lLmRvbmUpewogICAgICBpZighc3RhdGUudW5wbGFjZWQuaW5jbHVkZXMocGxhY2VIZXJvKSlwbGFjZUhlcm89c3RhdGUudW5wbGFjZWRbMF07CiAgICAgIGNvbnRyb2xzPSc8ZGl2IGNsYXNzPSJjb250cm9sLXRpdGxlIj7supDrpq3thLAg67Cw7LmYIDxzcGFuIGNsYXNzPSJ0aW1lciIgZGF0YS1kZWFkbGluZT48L3NwYW4+PC9kaXY+JysKICAgICAgICAnPHAgY2xhc3M9ImhpbnQiPuy6kOumre2EsOulvCDrgYzqsbDrgpgg7ISg7YOd7ZWcIOuSpCDrp7UgJysoc3RhdGUuc2lkZT8n7JWE656Y7Kq9Jzon7JyE7Kq9JykrJyDspITsnYQg64iE66W07IS47JqULjwvcD48ZGl2IGNsYXNzPSJtaW5pLXJvdyI+JysKICAgICAgICBzdGF0ZS51bnBsYWNlZC5tYXAocz0+JzxidXR0b24gY2xhc3M9Im1pbmktaGVybyAnKyhzPT09cGxhY2VIZXJvPydhY3RpdmUnOicnKSsnIiBkYXRhLWFjdD0icGxhY2Utc2VsZWN0IiBkYXRhLWlkPSInK3MrJyI+JytwaWMocywnbWluaS1waWMnKStoZXJvZXNbc10ubmFtZSsnPC9idXR0b24+Jykuam9pbignJykrJzwvZGl2Pic7CiAgICB9ZWxzZSBjb250cm9scz0nPHAgY2xhc3M9IndhaXRpbmciPuyDgeuMgCDrsLDsuZjrpbwg6riw64uk66Ck7JqULjwvcD4nOwogIH1lbHNlIGlmKHBoPT09J21vdmUnKXsKICAgIGlmKCFtZS5kb25lJiZzdGF0ZS5uZXh0TW92ZSl7CiAgICAgIGNvbnN0IHU9Z2V0VW5pdChzdGF0ZS5uZXh0TW92ZSksaD1oZXJvZXNbc3RhdGUubmV4dE1vdmVdOwogICAgICBjb250cm9scz0nPGRpdiBjbGFzcz0iY29udHJvbC10aXRsZSI+7Iqk7ZS865OcICcrc3RhdGUubW92ZVNwZWVkKycgwrcgJytoLm5hbWUrJyDsnbTrj5k8L2Rpdj4nKwogICAgICAgICc8cCBjbGFzcz0iaGludCI+7LqQ66at7YSw66W8IO2MjOuegCDsubjsnLzroZwg64GM7Ja0IOuGk+ycvOyEuOyalC4g7JuQ656YIOy5uOyXkCDrhpPsnLzrqbQg64uk7IucIOqzoOulvCDsiJgg7J6I7Ja07JqULiDsi5zqsITsnYAg6rOE7IaNIO2dmOufrOyalC48L3A+PGRpdiBjbGFzcz0iYWN0aW9uLXJvdyI+JysKICAgICAgICAnJysnPC9kaXY+JzsKICAgIH1lbHNlIGNvbnRyb2xzPSc8cCBjbGFzcz0id2FpdGluZyI+JysobWUuZG9uZT8n7IOB64yAIOydtOuPmSDrqoXroLnsnYQg6riw64uk66Ck7JqULic6J+yKpO2UvOuTnCAnK3N0YXRlLm1vdmVTcGVlZCsnIOywqOuhgOyYiOyalC4g7IOB64yA7J2YIOyEoO2DneydhCDquLDri6TroKTsmpQuJykrJzwvcD4nOwogIH1lbHNlIGNvbnRyb2xzPSc8cCBjbGFzcz0id2FpdGluZyI+7KCE7YisIOynhO2WiSDspJEnKyhzdGF0ZS5yZXZlcnNlPycgwrcg7Iqk7ZS865OcIOyInOyEnCDrsJjsoIQnOicnKSsnPC9wPic7CiAgcmV0dXJuICc8ZGl2IGNsYXNzPSJiYXR0bGUtbGF5b3V0Ij48ZGl2IGNsYXNzPSJiYXR0bGUtbWFpbiI+JytzdGF0dXMraG9sZEJhcigpK3NwZWVkR2F1Z2UoKSsKICAgICc8ZGl2IGNsYXNzPSJib2FyZC1mcmFtZSI+PGNhbnZhcyBpZD0iYm9hcmQiIHdpZHRoPSI4NjQiIGhlaWdodD0iODY0IiBhcmlhLWxhYmVsPSI5w5c5IOyghO2IrCDrp7UiPjwvY2FudmFzPjwvZGl2PicrCiAgICAnPGRpdiBjbGFzcz0ibGVnZW5kIj48c3Bhbj48aSBjbGFzcz0iYmx1ZSI+PC9pPuydtOuPmTwvc3Bhbj48c3Bhbj48aSBjbGFzcz0icmVkIj48L2k+6rO16rKpIOuylOychDwvc3Bhbj48c3Bhbj48aSBjbGFzcz0iZ29sZCI+PC9pPuuqqeyggeyngDwvc3Bhbj48c3BhbiBjbGFzcz0idGFwLWhpbnQiPuy6kOumre2EsOulvCDriITrpbTrqbQg7KCV67O0PC9zcGFuPjwvZGl2PicrCiAgICAnPGFzaWRlIGNsYXNzPSJwYW5lbCBiYXR0bGUtY29udHJvbHMiPicrY29udHJvbHMrCiAgICAnPC9hc2lkZT48L2Rpdj4nOwp9CmZ1bmN0aW9uIHJlbmRlcigpewogIGNvbnN0IHN5PXdpbmRvdy5zY3JvbGxZOwogIGFwcC5pbm5lckhUTUw9c2NyZWVuPT09J2hvbWUnP2hvbWUoKTpzY3JlZW49PT0ncm9vbXMnP3Jvb21zKCk6c2NyZWVuPT09J3BhaXInP3BhaXJpbmcoKTpzY3JlZW49PT0nY29kZXgnP2NvZGV4KCk6c2NyZWVuPT09J3J1bGVzJz9ydWxlcygpOmdhbWUoKTsKICBjb25zdCBtb3Rpb249c2NyZWVuLHNhbWU9bW90aW9uPT09c2NyZWVuTW90aW9uOwogIGlmKG1vdGlvbiE9PXNjcmVlbk1vdGlvbil7c2NyZWVuTW90aW9uPW1vdGlvbjthcHAuY2xhc3NMaXN0LnJlbW92ZSgnc2NyZWVuLWVudGVyJyk7dm9pZCBhcHAub2Zmc2V0V2lkdGg7YXBwLmNsYXNzTGlzdC5hZGQoJ3NjcmVlbi1lbnRlcicpO30KICBpZihzYW1lJiZzeT4wKXdpbmRvdy5zY3JvbGxUbygwLHN5KTsKICBnYXVnZUtleT0nJzsKICBwYWludFNwcml0ZXMoKTt1cGRhdGVUaW1lcigpO2lmKG1vZGFsKXNob3dEZXRhaWwobW9kYWwsbW9kYWxTaWRlPT09bnVsbD9udWxsOihnZXRVbml0KG1vZGFsLG1vZGFsU2lkZSl8fG51bGwpKTsKfQpjb25zdCBDQVJEX01BUks9WydLJywnUScsJ+KYhSddLENBUkRfTkFNRT1bJ+2CuScsJ+2AuCcsJ+yhsOy7pCddOwpmdW5jdGlvbiBjYXJkVHJhY2soKXtyZXR1cm4gJyc7fQpmdW5jdGlvbiBjYXJkTGluZSgpe3JldHVybiAnJzt9CmZ1bmN0aW9uIHN0YXQoYmFzZSx1cCxkb3duKXsKICByZXR1cm4gdXB8fGRvd24/YmFzZSsodXA/JyA8aSBjbGFzcz0idXAiPisnK3VwKyc8L2k+JzonJykrKGRvd24/JyA8aSBjbGFzcz0iZG93biI+LScrZG93bisnPC9pPic6JycpKycgPSAnKyhiYXNlK3VwLWRvd24pOmJhc2U7Cn0KZnVuY3Rpb24gc3RhdFJvd3Mocyx1KXsKICBjb25zdCBoPWhlcm9lc1tzXSxhcm1vcj11P3UuYXJtb3IrdS5mb3J0K3UuYm9udXM6aC5hcm1vcixocD11P01hdGgubWF4KDAsdS5ocCk6aC5ocDsKICBjb25zdCBhdGtEaWZmPXU/dG90YWxBdGsodSktaC5hdGs6MCxyYW5nZT11P3JhbmdlT2YodSk6aC5yYW5nZTsKICByZXR1cm4gW1sn7LK066ClJyxzdGF0KGguaHAsMCxoLmhwLWhwKV0sWyfrsKnslrTroKUnLHN0YXQoaC5hcm1vcixNYXRoLm1heCgwLGFybW9yLWguYXJtb3IpLE1hdGgubWF4KDAsaC5hcm1vci1hcm1vcikpXSwKICAgIFsn6rO16rKp66ClJyxzdGF0KGguYXRrLE1hdGgubWF4KDAsYXRrRGlmZiksTWF0a5aXgoMCwtYXRrRGlmZikpXSxbJ+yCrOqxsOumrCcsc3RhdChoLnJhbmdlLDAsaC5yYW5nZS1yYW5nZSldLAogICAgWyfsnbTrj5nroKUnLGgubW92ZV0sWyfqs7Xqsqkg64yA7IOBJyxoLnRhcmdldHMrJ+uqhSddLFsn6rO16rKpIOycoO2YlScsaC50eXBlXV07Cn0KZnVuY3Rpb24gaG9sZEJhcigpewogIGNvbnN0IHM9c3RhdGU7bGV0IHRleHQ9J+qxsOygkCDruYTslrQg7J6I7J2MIMK3IDPthLQg7Jew7IaNIOygkOugue2VmOuptCDsirnrpqwnOwogIGlmKHMuY29udGVzdGVkKXRleHQ9J+qxsOygkCDqtZDsoIQg7KSRIMK3IOygkOuguSDstIjquLDtmZQnOwogIGVsc2UgaWYocy5ob2xkKXtjb25zdCBbbixzaWRlXT1zLmhvbGQuc3BsaXQoJzonKS5tYXAoTnVtYmVyKTsKICAgIHRleHQ9KHNpZGU9PT1zLnNpZGU/J+yVhOq1sCAnOifsoIEgJykraGVyb2VzW25dLm5hbWUrJyDsoJDroLkgJytzLmhvbGRDb3VudCsnLzMgwrcgJytNYXRoLm1heCgwLDMtcy5ob2xkQ291bnQpKyfthLQg64Ko7J2MJzt9CiAgcmV0dXJuICc8ZGl2IGNsYXNzPSJob2xkLWJhciI+Jyt0ZXh0Kyc8c21hbGw+7YS0ICcrcy50dXJuKycvMzA8L3NtYWxsPjwvZGl2Pic7Cn0KbGV0IG9wZW5lZEF0PTA7CmZ1bmN0aW9uIHNob3dEZXRhaWwocyx1bml0PW51bGwpewogIGlmKCFkb2N1bWVudC5xdWVyeVNlbGVjdG9yKCcubW9kYWwtYmFjaycpKW9wZW5lZEF0PXBlcmZvcm1hbmNlLm5vdygpOwogIGRvY3VtZW50LnF1ZXJ5U2VsZWN0b3IoJy5tb2RhbC1iYWNrJyk/LnJlbW92ZSgpO21vZGFsPXM7bW9kYWxTaWRlPXVuaXQ/dW5pdC5zaWRlOm51bGw7CiAgY29uc3QgaD1oZXJvZXNbc10sZWw9ZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7ZWwuY2xhc3NOYW1lPSdtb2RhbC1iYWNrJzsKICBlbC5pbm5lckhUTUw9JzxzZWN0aW9uIGNsYXNzPSJwYW5lbCBkZXRhaWwiIHJvbGU9ImRpYWxvZyIgYXJpYS1tb2RhbD0idHJ1ZSIgYXJpYS1sYWJlbD0iJytoLm5hbWUrJyDsoJXrs7QiPicrCiAgICAnPGJ1dHRvbiBjbGFzcz0iY2xvc2UiIGRhdGEtYWN0PSJjbG9zZSIgYXJpYS1sYWJlbD0i64ur6riwIj7DlzwvYnV0dG9uPjxkaXYgY2xhc3M9ImRldGFpbC1oZWFkIj4nK3BpYyhzLCdkZXRhaWwtcGljJykrCiAgICAnPGRpdj48c3BhbiBjbGFzcz0iZXllYnJvdyI+JytoLnJvbGUrJyDCtyDsiqTtlLzrk5wgJytzKyc8L3NwYW4+PGgyPicraC5uYW1lKyc8L2gyPjwvZGl2PjwvZGl2PicrCiAgICAnPGRpdiBjbGFzcz0ic3RhdHMtZ3JpZCI+JytzdGF0Um93cyhzLHVuaXQpLm1hcCgoW2ssdl0pPT4nPHNwYW4+JytrKycgPGI+Jyt2Kyc8L2I+PC9zcGFuPicpLmpvaW4oJycpKwogICAgJzwvZGl2PjxoMz4nKyh1bml0Pyftmo3rk53tlZwg7Yyo7Iuc67iMJzon7Yyo7Iuc67iMJykrJzwvaDM+JytoLnNraWxscy5tYXAoKFtuLGRdLGkpPT4hdW5pdHx8dW5pdC5za2lsbHMuaW5jbHVkZXMoaSk/JzxkaXYgY2xhc3M9InNraWxsIj48Yj4nKyhpKzEpKycuICcrbisnPC9iPjxwPicrZCsnPC9wPjwvZGl2Pic6JycpLmpvaW4oJycpKwogICAgKHVuaXQmJiF1bml0LnNraWxscy5sZW5ndGg/JzxwPu2ajeuTne2VnCDtjKjsi5zruIzqsIAg7JeG7Ja07JqULjwvcD4nOicnKStjYXJkVHJhY2socyx1bml0KSsnPC9zZWN0aW9uPic7CiAgZG9jdW1lbnQuYm9keS5hcHBlbmQoZWwpO3BhaW50U3ByaXRlcygpO2VsLnF1ZXJ5U2VsZWN0b3IoJy5jbG9zZScpLmZvY3VzKHtwcmV2ZW50U2Nyb2xsOnRydWV9KTsKfQpmdW5jdGlvbiB1cGRhdGVUaW1lcigpewogIGlmKCFzdGF0ZSlyZXR1cm47CiAgY29uc3Qgc2Vjb25kcz1jb3VudGRvd24uc2Vjb25kcygpLG1zPWNvdW50ZG93bi5yZW1haW5pbmcoKTsKICBkb2N1bWVudC5xdWVyeVNlbGVjdG9yQWxsKCdbZGF0YS1kZWFkbGluZV0nKS5mb3JFYWNoKGVsPT5lbC50ZXh0Q29udGVudD1zZWNvbmRzPT09bnVsbD8nJzpzZWNvbmRzKyfstIgnKTsKICBjb25zdCBjbG9jaz1kb2N1bWVudC5xdWVyeVNlbGVjdG9yKCcjbW92ZS1jbG9jaycpOwogIGlmKGNsb2NrJiZtcyE9PW51bGwpewogICAgY2xvY2sucXVlcnlTZWxlY3RvcignLmNsb2NrLXNlY29uZHMnKS50ZXh0Q29udGVudD1zZWNvbmRzKyfstIgnOwogICAgY2xvY2sucXVlcnlTZWxlY3RvcignLmNsb2NrLW93bmVyJykudGV4dENvbnRlbnQ9c3RhdGUubmV4dE1vdmU/J+uCtCDsnbTrj5kg64Ko7J2AIOyLnOqwhCc6J+yDgeuMgCDsnbTrj5kg64Ko7J2AIOyLnOqwhCc7CiAgICBjbG9jay5xdWVyeVNlbGVjdG9yKCcuY2xvY2stZmlsbCcpLnN0eWxlLndpZHRoPShtcy8yMDApKyclJzsKICAgIGNsb2NrLmNsYXNzTGlzdC50b2dnbGUoJ3VyZ2VudCcsbXM8PTUwMDApOwogIH0KfQphc3luYyBmdW5jdGlvbiBhcGkocGF0aCxkYXRhKXsKICBsZXQgcmVzOwogIHRyeXtyZXM9YXdhaXQgZmV0Y2goJy4vYXBpLycrcGF0aCx7bWV0aG9kOidQT1NUJyxoZWFkZXJzOnsnQ29udGVudC1UeXBlJzonYXBwbGljYXRpb24vanNvbid9LGJvZHk6SlNPTi5zdHJpbmdpZnkoZGF0YSl9KTt9CiAgY2F0Y2h7dGhyb3cgRXJyb3IoJ+qyjOyehCDshJzrsoTsl5Ag7Jew6rKw7ZWgIOyImCDsl4bslrTsmpQuJyk7fQogIGxldCByZXN1bHQ7dHJ5e3Jlc3VsdD1hd2FpdCByZXMuanNvbigpO31jYXRjaHt0aHJvdyBFcnJvcign6rKM7J6EIOyEnOuyhCDsnZHri7XsnYQg7ZmV7J247ZWY7IS47JqULicpOwogIGlmKCFyZXMub2spdGhyb3cgRXJyb3IocmVzdWx0LmVycm9yfHwn7Jqk7LKt7J2EIOuymOumrO2VmOynhCDqrLvtlonstqzsmqQnKTsKICByZXR1cm4gcmVzdWx0Owp9CmxldCBsaXN0aW5nPWZhbHNlOwphc3luYyBmdW5jdGlvbiByZWZyZXNoUm9vbXMoKXsKICBpZihzY3JlZW4hPT0ncm9vbXMnfHxsaXN0aW5nKXJldHVybjtsaXN0aW5nPXRydWU7CiAgdHJ5ewogICAgY29uc3QgcmVzdWx0PWF3YWl0IGFwaSgnbGlzdCcse30pLGVsPWRvY3VtZW50LnF1ZXJ5U2VsZWN0b3IoJyNTb29tLWxpc3QnKTsKICAgIGlmKHNjcmVlbiE9PSdyb29tcyd8fCFlbClldHVybjsKICAgIGVsLmlubmVySFRNTD1yZXN1bHQucm9vbXMubGVuZ3RoP3Jlc3VsdC5yb29tcy5tYXAocj0+CiAgICAgICc8YnV0dG9uIGNsYXNzPSJnYW1lLWJ0biB3aWRlIiBkYXRhLWFjdD0iam9pbi1saXN0ZWQiIGRhdGEtY29kZT0iJytlc2Moci5jb2RlKSsnIj7qs7XqsJzrsKkgJytlc2Moci5jb2RlKSsnIMK3IOyeheyepTwvYnV0dG9uPicpLmpvaW4oJycpOgogICAgICAnPHAgY2xhc3M9ImhpbnQiPu2YhOyerCDsnoXsnqXtlaAg7IiYIOyeiOuKlCDqs7XqsJzrsKnsnbQg7JeG7Ja07JqULjwvcD4nOwogIH1jYXRjaChlKXtjb25zdCBlbD1kb2N1bWVudC5xdWVyeVNlbGVjdG9yKCcjcm9vbS1saXN0Jyk7aWYoZWwpZWwudGV4dENvbnRlbnQ9ZS5tZXNzYWdlO30KICBmaW5hbGx5e2xpc3Rpbmc9ZmFsc2U7fQp9CmFzeW5jIGZ1bmN0aW9uIGxlYXZlUm9vbSgpewogIGlmKHNlc3Npb24pe3RyeXthd2FpdCBhcGkoJ2xlYXZlJyxzZXNzaW9uKTt9Y2F0Y2h7fX0KICBzZXNzaW9uPW51bGw7c3RhdGU9bnVsbDt0cnl7c2Vzc2lvblN0b3JhZ2UucmVtb3ZlSXRlbSgncGl4ZWwtYXJlbmEtc2Vzc2lvbicpfWNhdGNoe30KICBzZWxlY3RlZD1bXTtnbygnaG9tZScpOwp9CmZ1bmN0aW9uIGFjY2VwdChzKXsKICBjb25zdCBwcmV2PXN0YXRlO3N0YXRlPXM7b2Zmc2V0PXMuc2VydmVyTm93LURhdGUubm93KCk7CiAgY29uc3QgZGVhZGxpbmU9cy5waGFzZT09PSdtb3ZlJz9zLm1vdmVEZWFkbGluZTpzLnBsYXllcnNbc2lkZV0/LmRlYWRsaW5lOwogIGNvdW50ZG93bi5zeW5jKFtzLmNvZGUscy5yb3VuZCxzLnR1cm4scy5waGFzZV0uam9pbignOicpLGRlYWRsaW5lLHMuc2VydmVyTm93KTsKICBpZihwcmV2Py5waGFzZSE9PXMucGhhc2V8fHByZXY/LnR1cm4hPT1zLnR1cm58fHByZXY/Lm5leHRNb3ZlIT09cy5uZXh0TW92ZSljbGVhckxpZnQoKTsKICBpZihzY3JlZW49PT0nZ2FtZScpe3N5bmNNb3Rpb24ocyk7YW5ub3VuY2VKb2tlcihzKTt9CiAgaWYoIXByZXZ8fHByZXYucGhhc2UhPT1zLnBoYXNlfHxwcmV2LnJvdW5kIT09cy5yb3VuZCl7dGVsZT1mYWxzZTtob3Zlcj1udWxsO3BsYWNlSGVybz1udWxsO2Nob29zaW5nQXVnbWVudD1mYWxzZTt9CiAgaWYocHJldj8ubmV4dE1vdmUhPT1zLm5leHRNb3ZlKXt0ZWxlPWZhbHNlO30KICBmb3IoY29uc3QgbiBvZiBzLm5vdGVzfHxbXSlpZighcHJldj8ubm90ZXM/LmluY2x1ZGVzKG4pKXRlbGwobik7CiAgY29uc3Qgc2lnPUpTT04uc3RyaW5naWZ5KFtzLnBoYXNlLHMucm91bmQscy50dXJuLHMubmV4dE1vdmUscy5tb3ZlU3BlZWQscy51bnBsYWNlZCxzLnBlbmRpbmcscy5yZXZlcnNlLHMuam9rZXJBY3RpdmF0aW9uLHMucGxheWVycyxzLnVuaXRzLHMub3V0Y29tZSxzLmdyYXZlcyxzLmhvbGRDb3VudCxzLmNvbnRlc3RlZF0pOwogIGlmKGRyYWc/LmtpbmQ9PT0nbW92ZScpe3VwZGF0ZVRpbWVyKCk7cmV0dXJuO30KICBpZihzY3JlZW49PT0nZ2FtZScmJnNpZyE9PXNpZ25hdHVyZSl7c2lnbmF0dXJlPXNpZztyZW5kZXIoKTthbm5vdW5jZVR1cm4ocyk7fWVsc2UgdXBkYXRlVGltZXIoKTsKfQphc3luYyBmdW5jdGlvbiBlbnRlcihwYXRoLGRhdGEpewogIGlmKGJ1c3kpcmV0dXJuO2J1c3k9dHJ1ZTsKICB0cnl7Y29uc3Qgaj1hd2FpdCBhcGkocGF0aCxkYXRhKTtzZXNzaW9uPXtjb2RlOmouc3RhdGUuY29kZSx0b2tlbjpqLnRva2VufTtzZXNzaW9uU3RvcmFnZS5zZXRJdGVtKCdwaXhlbC1hcmVuYS1zZXNzaW9uJyxKU09OLnN0cmluZ2lmeShzZXNzaW9uKSk7CiAgICBzdGF0ZT1udWxsO3NlbGVjdGVkPVtdO3NjcmVlbj0nZ2FtZSc7c2lnbmF0dXJlPScnO2FjY2VwdChqLnN0YXRlKTsKICB9Y2F0Y2goZSl7dGVsbChlLm1lc3NhZ2UpO31maW5hbGx5e2J1c3k9ZmFsc2U7fQp9CmFzeW5jIGZ1bmN0aW9uIGFjdChhY3Rpb24pewogIGlmKCFzZXNzaW9ufHxidXN5KXJldHVybiBmYWxzZTtidXN5PXRydWU7CiAgdHJ5e2NvbnN0IGo9YXdhaXQgYXBpKCdhY3Rpb24nLHsuLi5zZXNzaW9uLGFjdGlvbn0pO2FjY2VwdChqLnN0YXRlKTtyZXR1cm4gdHJ1ZTt9CiAgY2F0Y2goZSl7dGVsbChlLm1lc3NhZ2UpO3JldHVybiBmYWxzZTt9ZmluYWxseXtidXN5PWZhbHNlO30KfQphc3luYyBmdW5jdGlvbiBwb2xsKCl7CiAgaWYoIXNlc3Npb258fHBvbGxpbmd8fGJ1c3kpcmV0dXJuO3BvbGxpbmc9dHJ1ZTsKICB0cnl7Y29uc3Qgaj1hd2FpdCBhcGkoJ3N0YXRlJyxzZXNzaW9uKTthY2NlcHQoai5zdGF0ZSk7fQogIGNhdGNoKGUpe2lmKGUubWVzc2FnZS5pbmNsdWRlcygn7LC+7J2EIOyImCDsl4YnKXx8ZS5tZXNzYWdlLmluY2x1ZGVzKCfslYTri4jsl5DsmpQnKSl7c2Vzc2lvbj1udWxsO3N0YXRlPW51bGw7c2Vzc2lvblN0b3JhZ2UucmVtb3ZlSXRlbSgncGl4ZWwtYXJlbmEtc2Vzc2lvbicpO2lmKHNjcmVlbj09PSdnYW1lJylnbygncm9vbXMnKTt9fQogIGZpbmFsbHl7cG9sbGluZz1mYWxzZTt9Cn0KZG9jdW1lbnQuYWRkRXZlbnRMaXN0ZW5lcignc3VibWl0JyxlPT57CiAgaWYoZS50YXJnZXQuaWQ9PT0nam9pbi1mb3JtJyl7ZS5wcmV2ZW50RGVmYXVsdCgpO2xldCBjb2RlPW5ldyBGb3JtRGF0YShlLnRhcmdldCkuZ2V0KCdjb2RlJykudG9TdHJpbmcoKS50cmltKCk7aWYoL15cZHs2fSQvLnRlc3QoY29kZSkpZW50ZXIoJ2pvaW4nLHtjb2RlfSk7ZWxzZSB0ZWxsKCfrsKkg7L2U65OcIDbsnpDrpqzrpbwg7J6F66Cl7ZWY7IS47JqULicpO30KfSk7CmRvY3VtZW50LmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJyxhc3luYyBlPT57CiAgaWYoZS50YXJnZXQuY2xvc2VzdD8uKCcubW9kYWwtYmFjaycpJiZwZXJmb3JtYW5jZS5ub3coKS1vcGVuZWRBdDw0NTApe2UucHJldmVudERlZmF1bHQoKTtyZXR1cm47fQogIGlmKGUudGFyZ2V0LmNsYXNzTGlzdC5jb250YWlucygnbW9kYWwtYmFjaycpKXttb2RhbD1udWxsO2UudGFyZ2V0LnJlbW92ZSgpO3JldHVybjt9CiAgY29uc3QgYj1lLnRhcmdldC5jbG9zZXN0KCdbZGF0YS1hY3RdJyk7aWYoIWJ8fGIuZGlzYWJsZWQpcmV0dXJuOwogIGNvbnN0IGE9Yi5kYXRhc2V0LmFjdCxpZD0rYi5kYXRhc2V0LmlkOwogIGlmKGE9PT0ndGVsZScmJm1vdGlvbkJ1c3koKSl7dGVsbCgn7J2064+ZIOyXsOy2nOydtCDrgZ3rgpjrqbQg7KGw7J6R7ZWgIOyImCDsnojslrTsmpQuJyk7cmV0dXJuO30KICBpZihbJ2hvbWUnLCdyb29tcycsJ2NvZGV4JywncnVsZXMnXS5pbmNsdWRlcyhhKSYmIW1hdGNoTWVkaWEoJyhwcmVmZXJzLXJlZHVjZWQtbW90aW5nOiByZWR1Y2UpJykubWF0Y2hlcyl7CiAgICBpZihiLmRhdGFzZXQucHJlc3NpbmcpcmV0dXJuO2IuZGF0YXNldC5wcmVzc2luZz0nMSc7CiAgICBjb25zdCBwcmVzcz1iLmFuaW1hdGUoW3t0cmFuc2Zvcm06J3NjYWxlKDEpJ30se3RyYW5zZm9ybTonc2NhbGUoLjk1KScsb2Zmc2V0Oi4zNX0se3RyYW5zZm9ybTonc2NhbGUoMS4wMjUpJyxvZmZzZXQ6Ljc1fSx7dHJhbnNmb3JtOidzY2FsZSgxKSd9XSwKICAgICAge2R1cmF0aW9uOjE3MCxlYXNpbmc6J2Vhc2Utb3V0J30pOwogICAgdHJ5e2F3YWl0IHByZXNzLmZpbmlzaGVkO31jYXRjaHt9CiAgICBpZighYi5pc0Nvbm5lY3RlZClyZXR1cm47ZGVsZXRlIGIuZGF0YXNldC5wcmVzc2luZzsKICB9CiAgaWYoWydob21lJywncm9vbXMnLCdjb2RleCcsJ3J1bGVzJ10uaW5jbHVkZXMoYSkpe2dvKGEpO3JldHVybjt9CiAgaWYoYT09PSdjcmVhdGUtcHVibGljJ3x8YT09PSdjcmVhdGUtcHJpdmF0ZScpe2F3YWl0IGVudGVyKCdjcmVhdGUnLHtwdWJsaWNSb29tOmE9PT0nY3JlYXRlLXB1YmxpYyd9KTtyZXR1cm47fQogIGlmKGE9PT0ncmVmcmVzaC1yb29tcycpe2F3YWl0IHJlZnJlc2hSb29tcygpO3JldHVybjt9CiAgaWYoYT09PSdqb2luLWxpc3RlZCcpexdhbGl0IGVudGVyKCdqb2luJyx7Y29kZTpiLmRhdGFzZXQuY29kZX0pO3JldHVybjt9CiAgaWYoYT09PSdzaGFyZS1jb2RlJyl7CiAgICBjb25zdCB2YWx1ZT0nUGl4ZWwgQXJlbmEg67CpIOy9lOuTnCAnK3N0YXRlLmNvZGU7CiAgICBpZihuYXZpZ2F0b3Iuc2hhcmUpe3RyeXthd2FpdCBuYXZpZ2F0b3Iuc2hhcmUoe3RleHQ6dmFsdWV9KTtyZXR1cm47fWNhdGNoKGUpe2lmKGUubmFtZT09PSdBYm9ydEVycm9yJylyZXR1cm47fX0KICAgIHRyeXthd2FpdCBuYXZpZ2F0b3IuY2xpcGJvYXJkLndyaXRlVGV4dChzdGF0ZS5jb2RlKTt0ZWxsKCfrsKkg7L2U65Oc66W8IOuzteyCrO2WiOyWtOyalC4nKTt9Y2F0Y2h7dGVsbCgn67CpIOy9lOuTnCAnK3N0YXRlLmNvZGUpO31yZXR1cm47CiAgfQogIGlmKGE9PT0ncmVzdW1lJyl7aWYoc2Vzc2lvbil7c2NyZWVuPSdnYW1lJztzaWduYXR1cmU9Jyc7YXdhaXQgcG9sbCgpO2lmKHN0YXRlKXJlbmRlcigpO31yZXR1cm47fQogIGlmKGE9PT0nbGVhdmUnKXthd2FpdCBsZWF2ZVJvb20oKTtyZXR1cm47fQogIGlmKGE9PT0nY29weScpe3RyeXthd2FpdCBuYXZpZ2F0b3IuY2xpcGJvYXJkLndyaXRlVGV4dChzdGF0ZS5jb2RlKTt0ZWxsKCfrsKkg7L2U65Oc66W8IOuzteyCrO2WiOyWtOyalC4nKTt9Y2F0Y2h7dGVsbCgn67CpIOy9lOuTnCAnK3N0YXRlLmNvZGUpO31yZXR1cm47fQogIGlmKGE9PT0nZGV0YWlsJyl7c2hvd0RldGFpbChpZCk7cmV0dXJuO30KICBpZihhPT09J2Nsb3NlJyl7bW9kYWw9bnVsbDtkb2N1bWVudC5xdWVyeVNlbGVjdG9yKCcubW9kYWwtYmFjaycpPy5yZW1vdmUoKTtyZXR1cm47fQogIGlmKGE9PT0ncGljaycpewogICAgaWYoc2VsZWN0ZWQuaW5jbHVkZXMoaWQpKXNlbGVjdGVkPXNlbGVjdGVkLmZpbHRlcih2PT52IT09aWQpOwogICAgZWxzZSBpZihzZWxlY3RlZC5sZW5ndGg8MyYmc2VsZWN0ZWQucmVkdWNlKCh4LHkpPT54K3ksMCkraWQ8PTkpc2VsZWN0ZWQucHVzaChpZCk7CiAgICBlbHNle3RlbGwoJ+y1nOuMgCAz66qFLCDsiqTtlLzrk5wg7ZWp6rOEIDkg7J207ZWY66GcIOyEoO2Dne2VmOyEuOyalC4nKTtyZXR1cm47fXJlbmRlcigpO3JldHVybjsKICB9CiAgaWYoYT09PSdzdWJtaXQtdGVhbScpe2F3YWl0IGFjdCh7dHlwZTondGVhbScsdGVhbTpzZWxlY3RlZH0pO3JldHVybjt9CiAgaWYoYT09PSdhdWdtZW50Jyl7CiAgICBpZihjaG9vc2luZ0F1Z21lbnQpcmV0dXJuOwogICAgY2hvb3NpbmdBdWdtZW50PXRydWU7CiAgICBjb25zdCBpbmRleD0rYi5kYXRhc2V0LmluZGV4LHJvdW5kPXN0YXRlLnJvdW5kLG9mZmVyPXN0YXRlLnBsYXllcnNbc3RhdGUuc2lkZV0ub2ZmZXJzW2luZGV4XTsKICAgIHRyeXsKICAgICAgZHJhd0NhcmRDaG9pY2UoYixpbmRleCk7CiAgICAgIGlmKG9mZmVyPy5zPT09MyYmIW1hdGNoTWVkaWEoJyhwcmVmZXJzLXJlZHVjZWQtbW90aW5nOiByZWR1Y2UpJykubWF0Y2hlcykKICAgICAgICBhd2FpdCBuZXcgUHJvbWlzZShyZXNvbHZlPT5zZXRUaW1lb3V0KHJlc29sdmUsMzgwKSk7CiAgICAgIGlmKHN0YXRlPy5waGFzZT09PSdhdWdtZW50JyYmc3RhdGUucm91bmQ9PT1yb3VuZCYmCiAgICAgICAgc3RhdGUucGxheWVyc1

