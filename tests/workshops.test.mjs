// Run: node --test
// The module only talks to Foundry through globals, so a few stubs are enough to run the real code.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ROOT = new URL("..", import.meta.url).pathname;
const read = p => JSON.parse(fs.readFileSync(ROOT + p, "utf8"));
const LANG = read("lang/fr.json");
const DATA = read("scripts/data/attachments.json");
const MOD = "swffg-workshops";

// ---- Foundry stubs ---------------------------------------------------------------------------
const localize = k => k.split(".").reduce((o, p) => o?.[p], LANG) ?? k;
const format = (k, d) => localize(k).replace(/\{(\w+)\}/g, (_, n) => d[n] ?? `{${n}}`);
const setPath = (o, path, v) => { const ps = path.split("."); const last = ps.pop(); ps.reduce((x, p) => (x[p] ??= {}), o)[last] = v; };
let id = 0;
let warns, dialogs, chats, copied;

class Item {
  constructor(d) { Object.assign(this, structuredClone(d)); this.flags = d.flags?.[MOD] ?? {}; this.updates = []; this.id = `i${++id}`; }
  getFlag(_, k) { return this.flags[k]; }
  async setFlag(_, k, v) { this.flags[k] = structuredClone(v); }
  async update(u) {
    this.updates.push(u);
    for (const [k, v] of Object.entries(u)) {
      if (!k.startsWith("flags.")) { setPath(this, k, structuredClone(v)); continue; }
      const key = k.split(".").pop();
      if (key.startsWith("-=")) delete this.flags[key.slice(2)]; else this.flags[key] = structuredClone(v);
    }
  }
}
function actorWith(items) {
  const list = items.map(i => new Item(i));
  const actor = { name: "Testeur", id: "a1", items: list, system: { skills: {}, characteristics: {} },
    createEmbeddedDocuments: async (_, docs) => docs.map(d => { const it = new Item(d); list.push(it); return it; }) };
  list.get = i => list.find(x => x.id === i);
  list.forEach(i => { i.actor = actor; });
  return actor;
}
function world({ actor, pack, isGM = true } = {}) {
  globalThis.game = {
    packs: { get: pid => (pid === "world.oggdudeweapons" ? pack : undefined) },
    actors: Object.assign(actor ? [actor] : [], { get: () => null }),
    user: { character: actor ?? null, isGM },
    i18n: { lang: "fr", localize, format },
    modules: { get: () => ({ version: "test" }) },
    version: "13", system: { version: "2.0.3" },
    clipboard: { copyPlainText: s => { copied = s; } },
  };
}
// click a button of the last dialog, as DialogV2 does: callback(event, button, dialog).
// `values` is the smallest dialog element the callbacks need: field values by selector.
const press = (action, values = {}) => dialogs.at(-1).cfg.buttons.find(b => b.action === action)
  .callback(null, null, { element: { querySelector: s => ({ value: values[s] }), querySelectorAll: () => [] } });

beforeEach(() => {
  warns = []; dialogs = []; chats = []; copied = "";
  globalThis.ui = { notifications: { warn: m => warns.push(m), info() {}, error: m => { throw new Error(m); } } };
  globalThis.foundry = { utils: { getRoute: u => u, randomID: () => `r${++id}`, duplicate: structuredClone, setProperty: setPath } };
  globalThis.fetch = async u => ({ ok: true, json: async () => read(u.replace(`modules/${MOD}/`, "")) });
  globalThis.document = { createElement: () => ({}) };
  foundry.applications = { api: { DialogV2: class {
    constructor(cfg) { this.cfg = cfg; dialogs.push(this); }
    addEventListener() {} render() {} static confirm = async () => true;
  } } };
  globalThis.ChatMessage = { create: async m => { chats.push(m.content); }, getSpeaker: () => ({}) };
  globalThis.DicePoolFFG = class { renderDiceExpression() { return "pool"; } };
  globalThis.CONFIG = { Dice: { rolls: [class RollFFG {
    ffg = { success: 2, failure: 0, triumph: 0, despair: 0, advantage: 0, threat: 0, light: 0, dark: 0 };
    async evaluate() {} async toMessage() {}
  }] } };
  globalThis.location = { origin: "https://ma-table.example" };
  world();
});

const { applyAttachments, previewStats, withoutNamed } = await import("../scripts/lib/attach.mjs");
const frName = key => localize(`WKSH.attach.name.${key}`);
const saberHilt = { _id: "h1", type: "weapon", name: "Poignée", img: "x.webp",
  system: { skill: { value: "Lightsaber" }, hardpoints: { value: 5 }, itemmodifier: [{ name: "Défensif", system: {} }] },
  toObject() { return structuredClone({ name: this.name, img: this.img, system: this.system }); } };
const hiltPack = { getIndex: async () => [saberHilt, { _id: "b", type: "weapon", system: { skill: { value: "Ranged: Light" } } }],
  getDocuments: async q => { assert.deepEqual(q, { _id__in: ["h1"] }); return [saberHilt]; } };

// ---- the attachment engine -------------------------------------------------------------------
test("no mod of a weapon or armor part is dropped", async () => {
  for (const a of Object.values(DATA.attachments)) {
    if (a.family === "gear") continue;
    const { weaponMods, attachments } = await applyAttachments({ type: a.family }, [a.key], { family: a.family });
    assert.equal(weaponMods.length, a.baseMods.length, `${a.key}: base mods`);
    assert.equal(attachments[0].system.itemmodifier.length, a.addedMods.length, `${a.key}: added mods`);
  }
});

test("a talent mod becomes a readable note (ARMSPIKE grants Intimidating)", async () => {
  const { attachments } = await applyAttachments({ type: "armour" }, ["ARMSPIKE"], { family: "armor" });
  assert.ok(attachments[0].system.itemmodifier.some(m => m.name === "Talent : Intimidant"));
});

test("a crystal sets the base profile, and the preview agrees", async () => {
  const crystal = Object.values(DATA.attachments).find(a => a.isCrystal && a.baseMods.some(m => m.descriptor === "DAMSET"));
  const dmg = crystal.baseMods.find(m => m.descriptor === "DAMSET").count;
  const { weaponMods, baseZero } = await applyAttachments({ type: "weapon" }, [crystal.key], { family: "weapon" });
  const attrs = weaponMods.flatMap(m => Object.values(m.system.attributes));
  assert.ok(attrs.some(x => x.mod === "damage" && x.modtype === "Weapon Stat" && x.value === dmg));
  assert.equal(baseZero["system.damage.value"], 0);
  assert.equal(previewStats(DATA, { damage: 9, crit: 0 }, [crystal]).damage, dmg);
  assert.ok(previewStats(DATA, { damage: 0, crit: 0 }, []).crit >= 1);
});

test("withoutNamed removes one entry per recorded name", () => {
  const mods = [{ name: "A" }, { name: "B" }, { name: "A" }];
  assert.deepEqual(withoutNamed(mods, ["A"]).map(m => m.name), ["B", "A"]);
});

// ---- the workshops ---------------------------------------------------------------------------
test("every workshop opens in a world without the OggDude compendium", async () => {
  const actor = actorWith([]);
  world({ actor });
  for (const slug of ["weapon", "tuning", "potions", "atelier"]) {
    const { default: run } = await import(`../scripts/logic/${slug}.mjs`);
    await run();
  }
  assert.deepEqual(warns, [localize("WKSH.saber.noHilts")]); // the forge explains, the others open
  assert.equal(dialogs.length, 3);
});

test("forging a saber records which modifiers are ours and keeps the hilt's own", async () => {
  const actor = actorWith([]);
  world({ actor, pack: hiltPack });
  const { default: run } = await import("../scripts/logic/weapon.mjs");
  await run();
  await press("chat", { "#mode": "new", "#hilt": "0", "#crys": "0" });
  const saber = actor.items.at(-1);
  const names = saber.system.itemmodifier.map(m => m.name);
  assert.ok(names.includes("Défensif"));
  assert.deepEqual(saber.getFlag(MOD, "partMods"), names.filter(n => n !== "Défensif"));
});

test("recustom keeps the saber's own qualities and the player's description", async () => {
  const actor = actorWith([{ type: "weapon", name: "Sabre de Kira", flags: { [MOD]: { partMods: ["Ancien cristal"] } },
    system: { skill: { value: "Lightsaber" }, hardpoints: { value: 5 }, description: "<p>Hérité de mon maître.</p>",
      itemmodifier: [{ name: "Défensif", system: {} }, { name: "Ancien cristal", system: {} }] } }]);
  world({ actor });
  const { default: run } = await import("../scripts/logic/weapon.mjs");
  await run();
  await press("chat", { "#mode": "recustom", "#own": "0", "#crys": "0" });
  const saber = actor.items[0];
  const names = saber.system.itemmodifier.map(m => m.name);
  assert.ok(names.includes("Défensif"), "own quality kept");
  assert.ok(!names.includes("Ancien cristal"), "old part removed");
  assert.equal(saber.system.description, "<p>Hérité de mon maître.</p>");
  assert.ok(!saber.getFlag(MOD, "partMods").includes("Ancien cristal"));
});

test("activating a mod posts a card with the real number of successes", async () => {
  const actor = actorWith([{ type: "weapon", name: "Blaster", system: { hardpoints: { value: 3 }, itemmodifier: [],
    itemattachment: [{ name: "Lunette", system: { itemmodifier: [{ name: "Dégâts +1",
      system: { rank: 1, rank_current: 0, attributes: { x: { mod: "damage", modtype: "Weapon Stat", value: 1 } } } }] } }] } }]);
  world({ actor });
  const { default: run } = await import("../scripts/logic/tuning.mjs");
  await run();
  await press("mod");
  await press("ok", { "#att": "0", "#mod": "0" });
  assert.ok(chats.at(-1).includes(" 2)"), chats.at(-1));
  assert.ok(!chats.at(-1).includes("undefined"));
  assert.deepEqual(actor.items[0].system.itemmodifier.map(m => m.name), ["Dégâts +1 (Lunette)"]);
});

test("reverting an enrich keeps what was installed afterwards", async () => {
  const part = frName("ARMSPIKE");
  const actor = actorWith([{ type: "armour", name: "Armure", system: { itemmodifier: [{ name: "Renforcé", system: {} }],
    itemattachment: [{ name: part, system: { description: "", itemmodifier: [{ name: "Encaissement +1",
      system: { rank: 1, rank_current: 1, attributes: { x: { mod: "soak", modtype: "Armor Stat", value: 1 } } } }] } }] } }]);
  world({ actor });
  const { enrichItems } = await import("../scripts/logic/enrich.mjs");
  const armor = actor.items[0];
  await enrichItems({});
  assert.deepEqual(armor.system.itemmodifier.map(m => m.name), ["Renforcé", `Encaissement +1 (${part})`]);
  assert.ok(armor.system.itemattachment[0].system.description);

  // later, a player installs another part
  armor.system.itemattachment.push({ name: "Posé plus tard", system: { description: "note", itemmodifier: [] } });
  armor.system.itemmodifier.push({ name: "Ajouté plus tard", system: {} });
  await enrichItems({ revert: true });
  assert.deepEqual(armor.system.itemmodifier.map(m => m.name), ["Renforcé", "Ajouté plus tard"]);
  assert.deepEqual(armor.system.itemattachment.map(a => a.name), [part, "Posé plus tard"]);
  assert.equal(armor.system.itemattachment[0].system.description, "");
  assert.equal(armor.getFlag(MOD, "enrichBackup"), undefined);
});

test("the bug report does not carry the server address", async () => {
  const { reportError } = await import("../scripts/util.mjs");
  const err = new Error("boom");
  err.stack = "Error: boom\n    at run (https://ma-table.example/modules/swffg-workshops/scripts/logic/weapon.mjs:18:27)";
  const log = console.error; console.error = () => {};
  try { reportError(err, "test"); } finally { console.error = log; }
  press("copy");
  assert.ok(copied.includes("/modules/swffg-workshops/scripts/logic/weapon.mjs:18:27"));
  assert.ok(!copied.includes("ma-table.example"));
});

test("the potion roll goes through the shared roll helper and opens the result", async () => {
  const actor = actorWith([]);
  world({ actor });
  const { default: run } = await import("../scripts/logic/potions.mjs");
  await run();
  await press("roll", { "#rec": "0", "#skill": "0" });
  assert.equal(dialogs.length, 2);
  assert.ok(dialogs.at(-1).cfg.buttons.some(b => b.action === "make"), "2 net successes: the item can be created");
});

test("dialogs are DialogV2: element content, icon classes, default button, width", async () => {
  const { openDialog } = await import("../scripts/util.mjs");
  let got;
  openDialog({ title: "T", content: `<input data-i="1">`, default: "b",
    buttons: { a: { icon: "fas fa-x", label: "A", callback: h => { got = h[0]; } }, b: { label: "B" } } }, { width: 400 });
  const { cfg } = dialogs.at(-1);
  assert.equal(cfg.window.title, "T");
  assert.equal(cfg.position.width, 400);
  assert.equal(cfg.content.innerHTML, `<input data-i="1">`); // an element, so Foundry does not clean it
  assert.deepEqual(cfg.buttons.map(b => [b.action, b.icon, b.default]), [["a", "fas fa-x", false], ["b", undefined, true]]);
  await cfg.buttons[0].callback(null, null, { element: "EL" });
  assert.equal(got, "EL");
  assert.equal(await cfg.buttons[1].callback(null, null, { element: "EL" }), undefined); // no callback: just closes
});

test("several ranks of an activatable stat mod are one +1 mod with N ranks, not a +N mod", async () => {
  const [key, mod] = Object.entries(DATA.attachments).flatMap(([k, a]) => a.addedMods.map(m => [k, m]))
    .find(([, m]) => m.descriptor === "DAMADD" && m.count > 1);
  const fam = DATA.attachments[key].family;
  const { attachments } = await applyAttachments({ type: fam }, [key], { family: fam });
  const made = attachments[0].system.itemmodifier.find(m => Object.values(m.system.attributes).some(x => x.mod === "damage"));
  assert.equal(made.system.rank, mod.count);
  assert.equal(made.system.rank_current, 0);
  assert.equal(Object.values(made.system.attributes)[0].value, 1);
  assert.equal(made.name, format("WKSH.mod.DAMADD", { n: 1 }));
});
