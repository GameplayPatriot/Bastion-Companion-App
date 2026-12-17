import { parseOrgs } from "./orgs.ts";
import assert from "node:assert/strict";
const entry = (cls: string, sid: string, name: string, rank: string) => `
<div class="box-content org ${cls}">
  <div class="inner-bg clearfix">
    <div class="left-col"><div class="inner"><div class="thumb"><a href="/orgs/${sid}"><img src="/media/x.png" /></a></div>
    <div class="info"><p class="entry"><a href="/orgs/${sid}" class="value data2">${name}</a></p>
      <p class="entry"><span class="label data2">Spectrum Identification (SID)</span><strong class="value data2">${sid}</strong></p>
      <p class="entry"><span class="label data2">Organization rank</span><strong class="value data2">${rank}</strong></p>
      <div class="ranking data2"><span class="active"></span><span class="active"></span><span></span></div>
    </div></div></div>
  </div>
</div>`;
// RSI's layout
const page = `<h1>CITIZEN DOSSIER</h1><div class="title">Main organization</div>` +
  entry("main visibility-V", "PATRIOT", "Patriot Industries", "Founder") +
  `<div class="title">Affiliation</div>` + entry("affiliation visibility-V", "HAULERS", "Galactic Haulers Guild", "Associate") +
  entry("affiliation visibility-R", "", "", "") +
  entry("affiliation visibility-V", "AAA", "A&#179; &amp; Co", "Mooks");
let r = parseOrgs(page);
assert.deepEqual(r.orgs, [
  { sid: "PATRIOT", name: "Patriot Industries", rank: "Founder", main: true },
  { sid: "HAULERS", name: "Galactic Haulers Guild", rank: "Associate", main: false },
  { sid: "AAA", name: "A³ & Co", rank: "Mooks", main: false },
]);
assert.equal(r.hidden, 1);
// No main org (only affiliations), redacted main
r = parseOrgs(entry("main visibility-R", "", "", "") + entry("affiliation visibility-V", "SCUK", "Star Citizen UK", "Initiate"));
assert.deepEqual(r.orgs.map((o) => [o.sid, o.main]), [["SCUK", false]]); assert.equal(r.hidden, 1);
// Different class names: falls back to the labels
const plain = page.replace(/class="box-content org [^"]*"/g, 'class="card"');
r = parseOrgs(plain);
assert.deepEqual(r.orgs.map((o) => [o.sid, o.name, o.main, o.rank]), [["PATRIOT", "Patriot Industries", true, "Founder"], ["HAULERS", "Galactic Haulers Guild", false, "Associate"], ["AAA", "A³ & Co", false, "Mooks"]]);
// Empty page, and a non-ASCII rank and numeric SID
assert.deepEqual(parseOrgs("<html>No organizations</html>"), { orgs: [], hidden: 0 });
r = parseOrgs(entry("affiliation visibility-V", "544", "烛龙舰队", "陆战中尉"));
assert.deepEqual(r.orgs, [{ sid: "544", name: "烛龙舰队", rank: "陆战中尉", main: false }]);
// A sneaky SID with markup is rejected
r = parseOrgs(entry("affiliation visibility-V", "BAD SID!", "x", "y")); assert.equal(r.orgs.length, 0); assert.equal(r.hidden, 1);
console.log("org parser: all checks pass");
// The copy inside index.ts must match orgs.ts.
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("./orgs.ts", import.meta.url), "utf8").replace("export type RsiOrg", "type RsiOrg").replace("export function parseOrgs", "function parseOrgs");
assert.ok(readFileSync(new URL("./index.ts", import.meta.url), "utf8").includes(src), "index.ts has an old copy of parseOrgs");
console.log("index.ts copy matches");
