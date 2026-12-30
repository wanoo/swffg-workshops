/** GM utility — retrofit existing world weapons/armor whose attachments were built before the
 *  workshop or dragged from the compendium: backfill readable attachment descriptions and (where the
 *  attachment is a known dataset part) ensure its numeric mods work via the base item's itemmodifier
 *  (the only path swffg 2.0.3 sums into the profile — an attachment's own mods are never summed).
 *  Idempotent, backs up originals, fully revertible. */
import { MOD, t } from "../util.mjs";
import { loadAttachmentData, withoutNamed } from "../lib/attach.mjs";

function targets() {
  const out = [];
  for (const a of game.actors)
    for (const it of a.items)
      if ((it.type === "weapon" || it.type === "armour") && (it.system?.itemattachment?.length))
        out.push(it);
  return out;
}

/** Mirrors the base item still lacks: one per active rank of each numeric mod of a known part. */
function missingMirrors(baseMods, atts, nameToKey, type) {
  const out = [];
  for (const a of atts) {
    if (!nameToKey.get(a.name)) continue;
    for (const nm of a.system?.itemmodifier || []) {
      const attrs = Object.values(nm.system?.attributes || {}).filter(x => /Weapon Stat|Armor Stat|Stat/i.test(x?.modtype || ""));
      if (!attrs.length) continue;
      const name = `${nm.name} (${a.name})`;
      const already = (baseMods || []).filter(m => m.name === name).length; // idempotent
      for (let r = already; r < (Number(nm.system?.rank_current) || 0); r++)
        out.push({ name, type: "itemmodifier",
          system: { active: true, rank: 1, rank_current: 1, description: "", type,
            attributes: Object.fromEntries(attrs.map(x => [foundry.utils.randomID(), { ...x }])), itemmodifier: [], adjusteditemmodifer: [] } });
    }
  }
  return out;
}

/** Undo an enrich. Only what the enrich added is removed (recomputed from the backup), so parts
 *  installed and mods activated since then stay on the item. */
async function revertItem(it, nameToKey) {
  const bk = it.getFlag(MOD, "enrichBackup");
  if (!bk) return false;
  const bkAtts = bk.itemattachment || [];
  const added = missingMirrors(bk.itemmodifier, bkAtts, nameToKey, it.type).map(m => m.name);
  const filled = new Set(bkAtts.filter(a => !a.system?.description && nameToKey.get(a.name)).map(a => a.name));
  const atts = foundry.utils.duplicate(it.system.itemattachment || []);
  for (const a of atts)
    if (filled.has(a.name) && a.system.description === t(`attach.desc.${nameToKey.get(a.name)}`)) a.system.description = "";
  await it.update({ "system.itemmodifier": withoutNamed(it.system.itemmodifier, added), "system.itemattachment": atts,
    [`flags.${MOD}.-=enrichBackup`]: null, [`flags.${MOD}.-=enriched`]: null });
  return true;
}

/**
 * Non-destructive enrich of one item: backfill missing attachment descriptions from the dataset,
 * and mirror already-activated numeric attachment mods onto the base item (the system never sums an
 * attachment's own mods into the profile). Never rebuilds the whole item. Idempotent.
 */
async function enrichItem(it, nameToKey, { dryRun }) {
  const atts = foundry.utils.duplicate(it.system.itemattachment || []);
  const known = atts.some(a => nameToKey.get(a.name));
  if (!known) return null;

  let descs = 0;
  const mirrors = missingMirrors(it.system.itemmodifier, atts, nameToKey, it.type);
  for (const a of atts) {
    const key = nameToKey.get(a.name); if (!key) continue;
    if (!a.system.description) { const d = t(`attach.desc.${key}`); if (d && !d.startsWith("WKSH.")) { a.system.description = d; descs++; } }
  }
  if (!descs && !mirrors.length) return null;
  if (dryRun) return { name: (it.actor?.name || "?") + " · " + it.name, descs, mods: mirrors.length };

  if (!it.getFlag(MOD, "enrichBackup"))
    await it.setFlag(MOD, "enrichBackup", { itemmodifier: it.system.itemmodifier, itemattachment: it.system.itemattachment,
      damage: it.system.damage?.value, crit: it.system.crit?.value });
  const upd = { "system.itemattachment": atts, [`flags.${MOD}.enriched`]: game.modules.get(MOD).version };
  if (mirrors.length) upd["system.itemmodifier"] = [...(it.system.itemmodifier || []), ...mirrors];
  await it.update(upd);
  return { name: (it.actor?.name || "?") + " · " + it.name, descs, mods: mirrors.length, done: true };
}

export async function enrichItems({ dryRun = false, revert = false } = {}) {
  if (!game.user.isGM) return ui.notifications.warn(t("install.gmOnly"));
  const items = targets();
  const data = await loadAttachmentData();
  const nameToKey = new Map(Object.keys(data.attachments).map(k => [t(`attach.name.${k}`), k]));
  if (revert) {
    let n = 0; for (const it of items) if (await revertItem(it, nameToKey)) n++;
    ui.notifications.info(t("enrich.reverted", { n }));
    return;
  }
  const rows = [];
  for (const it of items) { const r = await enrichItem(it, nameToKey, { dryRun }); if (r) rows.push(r); }
  if (dryRun) {
    const body = rows.length
      ? `<ul style="margin:.3em 0 0;padding-left:18px;font-size:12px">${rows.map(r => `<li>${r.name} — ${t("enrich.rowDetail", { descs: r.descs, mods: r.mods })}</li>`).join("")}</ul>`
      : `<p>${t("enrich.nothing")}</p>`;
    new Dialog({ title: t("enrich.dryTitle"), content: `<p>${t("enrich.dryLead", { n: rows.length })}</p>${body}`,
      buttons: { apply: { icon: '<i class="fas fa-wand-magic-sparkles"></i>', label: t("enrich.apply"), callback: () => enrichItems({}) },
        close: { icon: '<i class="fas fa-times"></i>', label: t("common.close") } }, default: "apply" }, { width: 480 }).render(true);
    return;
  }
  ui.notifications.info(t("enrich.done", { n: rows.filter(r => r.done).length }));
}

export default async function run() {
  if (!game.user.isGM) return ui.notifications.warn(t("common.gmOnly"));
  new Dialog({
    title: t("enrich.title"),
    content: `<p style="font-size:13px">${t("enrich.intro")}</p>
      <p style="font-size:12px;opacity:.8">${t("enrich.note")}</p>`,
    buttons: {
      dry: { icon: '<i class="fas fa-magnifying-glass"></i>', label: t("enrich.dryRun"), callback: () => enrichItems({ dryRun: true }) },
      apply: { icon: '<i class="fas fa-wand-magic-sparkles"></i>', label: t("enrich.apply"), callback: () => enrichItems({}) },
      revert: { icon: '<i class="fas fa-rotate-left"></i>', label: t("enrich.revert"), callback: () => enrichItems({ revert: true }) },
      cancel: { icon: '<i class="fas fa-times"></i>', label: t("common.cancel") },
    },
    default: "dry",
  }, { width: 460 }).render(true);
}
