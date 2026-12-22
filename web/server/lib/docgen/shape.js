'use strict';

const { lookupsFor, classOf } = require('./opentype');

const SARA_AM = 0x0e33;
const NIKHAHIT = 0x0e4d;
const SARA_AA = 0x0e32;
const isThai = (cp) => cp >= 0x0e00 && cp <= 0x0e7f;
const isAboveMark = (cp) => cp === 0x0e31 || (cp >= 0x0e34 && cp <= 0x0e37) || (cp >= 0x0e47 && cp <= 0x0e4e);
const isThaiMark = (cp) => cp === 0x0e31 || (cp >= 0x0e34 && cp <= 0x0e3a) || (cp >= 0x0e47 && cp <= 0x0e4e);

const GSUB_FEATURES = ['ccmp', 'locl', 'rlig'];
const GPOS_FEATURES = ['kern', 'mark', 'mkmk'];

function plan(font, script) {
  const key = `plan:${script}`;
  if (font[key]) return font[key];
  const tags = script === 'thai' ? ['thai', 'DFLT', 'latn'] : ['latn', 'DFLT'];
  font[key] = {
    gsub: lookupsFor(font.layout.gsub, tags, GSUB_FEATURES),
    gpos: lookupsFor(font.layout.gpos, tags, GPOS_FEATURES),
  };
  return font[key];
}

function makeContext(font) {
  const { gdef } = font.layout;
  const glyphClass = (gid) => classOf(gdef.glyphClass, gid);
  const isMark = (g) => glyphClass(g.gid) === 3 || (!gdef.glyphClass.size && g.mark);
  function ignored(lookup, g) {
    const cls = glyphClass(g.gid);
    const { flag } = lookup;
    if (flag & 2 && cls === 1) return true;
    if (flag & 4 && cls === 2) return true;
    if (flag & 8 && cls === 3) return true;
    if (cls === 3) {
      if (flag & 0x10) {
        const set = gdef.markSets[lookup.markSet];
        return !set || !set.has(g.gid);
      }
      const type = flag >> 8;
      if (type && classOf(gdef.markClass, g.gid) !== type) return true;
    }
    return false;
  }
  return { glyphClass, isMark, ignored };
}

function nextIndex(ctx, lookup, buf, i) {
  for (let j = i + 1; j < buf.length; j++) if (!ctx.ignored(lookup, buf[j])) return j;
  return -1;
}

function prevIndex(ctx, lookup, buf, i) {
  for (let j = i - 1; j >= 0; j--) if (!ctx.ignored(lookup, buf[j])) return j;
  return -1;
}

function matchContext(ctx, lookup, sub, buf, i) {
  const g = buf[i].gid;
  const test = (list, kind, n, gid) => {
    if (sub.kind === 'coverages') return list[n].has(gid);
    if (sub.format === 2) return classOf(sub.classes[kind], gid) === list[n];
    return list[n] === gid;
  };
  const tryRule = (rule) => {
    const input = sub.kind === 'coverages' ? rule.input.slice(1) : rule.input;
    const positions = [i];
    let j = i;
    for (let n = 0; n < input.length; n++) {
      j = nextIndex(ctx, lookup, buf, j);
      if (j < 0 || !test(input, 'input', n, buf[j].gid)) return null;
      positions.push(j);
    }
    let k = i;
    for (let n = 0; n < rule.backtrack.length; n++) {
      k = prevIndex(ctx, lookup, buf, k);
      if (k < 0 || !test(rule.backtrack, 'backtrack', n, buf[k].gid)) return null;
    }
    let m = j;
    for (let n = 0; n < rule.lookahead.length; n++) {
      m = nextIndex(ctx, lookup, buf, m);
      if (m < 0 || !test(rule.lookahead, 'lookahead', n, buf[m].gid)) return null;
    }
    return { positions, records: rule.records };
  };
  if (sub.kind === 'coverages') {
    if (!sub.input[0] || !sub.input[0].has(g)) return null;
    return tryRule(sub);
  }
  if (!sub.cov.has(g)) return null;
  const setIndex = sub.format === 2 ? classOf(sub.classes.input, g) : sub.cov.get(g);
  for (const rule of sub.sets[setIndex] || []) {
    const hit = tryRule(rule);
    if (hit) return hit;
  }
  return null;
}

function gsubAt(font, ctx, index, buf, i, depth) {
  const lookup = font.layout.gsub.lookups[index];
  if (!lookup || depth > 8 || ctx.ignored(lookup, buf[i])) return null;
  const g = buf[i];
  for (const sub of lookup.subs) {
    if (sub.type === 1 && sub.cov.has(g.gid)) {
      const n = sub.cov.get(g.gid);
      const gid = sub.delta !== undefined ? (g.gid + sub.delta) & 0xffff : sub.subs[n];
      if (gid === undefined) continue;
      buf[i] = { ...g, gid };
      return i + 1;
    }
    if (sub.type === 2 && sub.cov.has(g.gid)) {
      const seq = sub.seqs[sub.cov.get(g.gid)];
      if (!seq || !seq.length) continue;
      buf.splice(i, 1, ...seq.map((gid, k) => ({ ...g, gid, text: k === 0 ? g.text : '' })));
      return i + seq.length;
    }
    if (sub.type === 4 && sub.cov.has(g.gid)) {
      for (const lig of sub.sets[sub.cov.get(g.gid)] || []) {
        const positions = [i];
        let j = i;
        let ok = true;
        for (const comp of lig.comps) {
          j = nextIndex(ctx, lookup, buf, j);
          if (j < 0 || buf[j].gid !== comp) {
            ok = false;
            break;
          }
          positions.push(j);
        }
        if (!ok) continue;
        const text = positions.map((p) => buf[p].text).join('');
        for (let p = positions.length - 1; p >= 1; p--) buf.splice(positions[p], 1);
        buf[i] = { ...g, gid: lig.glyph, text };
        return i + 1;
      }
    }
    if (sub.type === 'ctx') {
      const hit = matchContext(ctx, lookup, sub, buf, i);
      if (!hit) continue;
      const positions = [...hit.positions];
      for (const r of hit.records) {
        const at = positions[r.seq];
        if (at === undefined || at >= buf.length) continue;
        const before = buf.length;
        gsubAt(font, ctx, r.lookup, buf, at, depth + 1);
        const delta = buf.length - before;
        if (delta) for (let p = 0; p < positions.length; p++) if (positions[p] > at) positions[p] += delta;
      }
      return positions[positions.length - 1] + 1;
    }
  }
  return null;
}

function gposAt(font, ctx, index, buf, i, depth) {
  const lookup = font.layout.gpos.lookups[index];
  if (!lookup || depth > 8 || ctx.ignored(lookup, buf[i])) return null;
  const g = buf[i];
  for (const sub of lookup.subs) {
    if (sub.type === 1 && sub.cov.has(g.gid)) {
      const v = sub.value || sub.values[sub.cov.get(g.gid)];
      g.xAdv += v.xAdv;
      g.xOff += v.xPla;
      g.yOff += v.yPla;
      return i + 1;
    }
    if (sub.type === 2 && sub.cov.has(g.gid)) {
      const j = nextIndex(ctx, lookup, buf, i);
      if (j < 0) continue;
      const second = buf[j];
      let pair = null;
      if (sub.format === 1) pair = (sub.sets[sub.cov.get(g.gid)] || new Map()).get(second.gid) || null;
      else {
        const row = sub.matrix[classOf(sub.c1, g.gid)];
        pair = row ? row[classOf(sub.c2, second.gid)] || null : null;
      }
      if (!pair) continue;
      g.xAdv += pair.v1.xAdv;
      g.xOff += pair.v1.xPla;
      g.yOff += pair.v1.yPla;
      second.xAdv += pair.v2.xAdv;
      second.xOff += pair.v2.xPla;
      second.yOff += pair.v2.yPla;
      return sub.vf2 ? j + 1 : i + 1;
    }
    if ((sub.type === 4 || sub.type === 5) && sub.markCov.has(g.gid)) {
      let j = i - 1;
      while (j >= 0 && ctx.glyphClass(buf[j].gid) === 3) j -= 1;
      if (j < 0) continue;
      const mark = sub.marks[sub.markCov.get(g.gid)];
      let target = null;
      if (sub.type === 4 && sub.baseCov.has(buf[j].gid)) target = sub.bases[sub.baseCov.get(buf[j].gid)][mark.cls];
      if (sub.type === 5 && sub.ligCov.has(buf[j].gid)) {
        const comps = sub.ligs[sub.ligCov.get(buf[j].gid)];
        target = comps.length ? comps[comps.length - 1][mark.cls] : null;
      }
      if (!target) continue;
      g.attach = { to: j, x: target.x - mark.anchor.x, y: target.y - mark.anchor.y };
      return i + 1;
    }
    if (sub.type === 6 && sub.markCov.has(g.gid)) {
      const j = prevIndex(ctx, lookup, buf, i);
      if (j < 0 || ctx.glyphClass(buf[j].gid) !== 3 || !sub.baseCov.has(buf[j].gid)) continue;
      const mark = sub.marks[sub.markCov.get(g.gid)];
      const target = sub.bases[sub.baseCov.get(buf[j].gid)][mark.cls];
      if (!target) continue;
      g.attach = { to: j, x: target.x - mark.anchor.x, y: target.y - mark.anchor.y };
      return i + 1;
    }
    if (sub.type === 'ctx') {
      const hit = matchContext(ctx, lookup, sub, buf, i);
      if (!hit) continue;
      for (const r of hit.records) {
        const at = hit.positions[r.seq];
        if (at !== undefined) gposAt(font, ctx, r.lookup, buf, at, depth + 1);
      }
      return hit.positions[hit.positions.length - 1] + 1;
    }
  }
  return null;
}

function runLookups(font, ctx, indices, buf, at) {
  for (const index of indices) {
    let i = 0;
    while (i < buf.length) {
      const next = at(font, ctx, index, buf, i, 0);
      i = next === null ? i + 1 : Math.max(next, i + 1);
    }
  }
}

function toGlyphs(font, text) {
  const out = [];
  const cps = [...text].map((c) => c.codePointAt(0));
  const canSplitAm = font.glyphId(NIKHAHIT) && font.glyphId(SARA_AA);
  for (const cp of cps) {
    if (cp === SARA_AM && canSplitAm) {
      let at = out.length;
      while (at > 0 && isAboveMark(out[at - 1].cp)) at -= 1;
      out.splice(at, 0, { cp: NIKHAHIT, gid: font.glyphId(NIKHAHIT), text: '', mark: true });
      out.push({ cp: SARA_AA, gid: font.glyphId(SARA_AA), text: String.fromCodePoint(SARA_AM), mark: false });
      continue;
    }
    out.push({ cp, gid: font.glyphId(cp), text: String.fromCodePoint(cp), mark: isThaiMark(cp) });
  }
  return out;
}

function shape(font, text) {
  const cps = [...text].map((c) => c.codePointAt(0));
  const script = cps.some(isThai) ? 'thai' : 'latn';
  const p = plan(font, script);
  const ctx = makeContext(font);
  const buf = toGlyphs(font, text);
  if (font.layout.gsub) runLookups(font, ctx, p.gsub, buf, gsubAt);
  for (const g of buf) {
    g.xAdv = font.advance(g.gid);
    g.xOff = 0;
    g.yOff = 0;
    g.attach = null;
  }
  if (font.layout.gpos) runLookups(font, ctx, p.gpos, buf, gposAt);
  let pen = 0;
  const out = [];
  buf.forEach((g, i) => {
    const mark = ctx.isMark(g);
    let x = pen + g.xOff;
    let y = g.yOff;
    if (g.attach && out[g.attach.to]) {
      x = out[g.attach.to].x + g.attach.x;
      y = out[g.attach.to].y + g.attach.y;
    }
    out.push({ gid: g.gid, text: g.text, x, y, mark, attached: Boolean(g.attach) });
    if (!mark) pen += g.xAdv;
    else if (!g.attach && i === 0) pen += g.xAdv;
  });
  return { glyphs: out, advance: pen };
}

module.exports = { shape, isThai, isThaiMark };
