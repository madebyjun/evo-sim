import { HUE_SD } from './params.js';

const N_TRAITS = 9;
const HUE = 7;
const DIET = 8;

export function geneDistance2(a, b, invSd, limit) {
  let s = 0;
  for (let i = 0; i < N_TRAITS; i++) {
    if (i === DIET) continue;
    let d = a[i] - b[i];
    if (i === HUE) {
      // 色相を直線距離で測らない：359° と 1° が最も遠い組になってしまうため。
      if (d > 180) d -= 360;
      else if (d < -180) d += 360;
      d /= HUE_SD;
    } else {
      d *= invSd[i];
    }
    s += d * d;
  }
  const n = a.length;
  for (let i = N_TRAITS; i < n; i++) {
    const d = a[i] - b[i];
    s += d * d;
    if (s > limit) return s;
  }
  return s;
}

export function diversity(creatures, invSd) {
  const n = creatures.length;
  if (n < 2) return 0;
  const m = Math.min(n, 64);
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < m; i++) {
    const a = creatures[Math.floor((i * n) / m)].g;
    for (let j = i + 1; j < m; j++) {
      const b = creatures[Math.floor((j * n) / m)].g;
      sum += Math.sqrt(geneDistance2(a, b, invSd, Infinity));
      pairs++;
    }
  }
  return sum / pairs;
}

// k-means や重心ベースの割り当てを使わない：クラスタ数を事前に決める必要があり、
// 「交配でつながっている集団＝1 種」という単連結の意味が失われるため。
export function recluster(creatures, invSd, threshold, minSize, state, keepAlive) {
  const n = creatures.length;
  const events = [];
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const t2 = threshold * threshold;
  for (let i = 0; i < n; i++) {
    const a = creatures[i].g;
    for (let j = i + 1; j < n; j++) {
      const ri = find(i);
      const rj = find(j);
      if (ri === rj) continue;
      if (geneDistance2(a, creatures[j].g, invSd, t2) <= t2) {
        if (ri < rj) parent[rj] = ri;
        else parent[ri] = rj;
      }
    }
  }

  const members = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let list = members.get(r);
    if (!list) members.set(r, (list = []));
    list.push(i);
  }
  const clusters = [];
  for (const [root, list] of members) {
    if (list.length >= minSize) clusters.push({ root, list });
  }
  clusters.sort((p, q) => q.list.length - p.list.length || p.root - q.root);

  const claimed = new Set();
  for (const { list } of clusters) {
    const votes = new Map();
    for (const i of list) votes.set(creatures[i].sp, (votes.get(creatures[i].sp) || 0) + 1);
    let prev = -1;
    let best = 0;
    for (const [sp, count] of votes) {
      if (count > best || (count === best && sp < prev)) {
        best = count;
        prev = sp;
      }
    }
    let id = prev;
    if (claimed.has(prev)) {
      id = state.nextSpecies++;
      events.push({ type: 'speciation', species: id, parent: prev });
    }
    claimed.add(id);
    for (const i of list) creatures[i].sp = id;
  }

  const alive = new Set();
  for (let i = 0; i < n; i++) alive.add(creatures[i].sp);
  const live = [];
  for (const sp of state.live) {
    if (alive.has(sp) || keepAlive === sp) live.push(sp);
    else events.push({ type: 'speciesExtinct', species: sp });
  }
  for (const sp of alive) if (!state.live.includes(sp)) live.push(sp);
  live.sort((p, q) => p - q);
  state.live = live;
  return events;
}
