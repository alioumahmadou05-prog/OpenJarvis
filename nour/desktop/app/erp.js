// Nour ↔ OpenERP / Odoo through its official XML-RPC API (works with OpenERP 6–7 and Odoo 8–18).
// Settings: server address, database, username; the password is stored encrypted (Keychain).
// Creating a sales order asks the user first and is verified by reading the order back.
const mac = require("./mac");
const { helpers: H } = mac;
const { obj, S } = H;
const secrets = require("./secrets");

// ---------------------------------------------------------------- minimal XML-RPC client (no dependencies)
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function ser(v) {
  if (v === null || v === undefined) return "<value><boolean>0</boolean></value>";
  if (typeof v === "boolean") return `<value><boolean>${v ? 1 : 0}</boolean></value>`;
  if (typeof v === "number") return Number.isInteger(v) ? `<value><int>${v}</int></value>` : `<value><double>${v}</double></value>`;
  if (typeof v === "string") return `<value><string>${esc(v)}</string></value>`;
  if (Array.isArray(v)) return `<value><array><data>${v.map(ser).join("")}</data></array></value>`;
  return `<value><struct>${Object.entries(v).map(([k, x]) => `<member><name>${esc(k)}</name>${ser(x)}</member>`).join("")}</struct></value>`;
}
function parseXML(xml) {                     // → tree of {n: name, c: children[], t: text}
  const root = { n: "#", c: [] }, stack = [root];
  const re = /<\?[^>]*\?>|<!--[\s\S]*?-->|<(\/?)([\w.:-]+)[^>]*?(\/?)>|([^<]+)/g; let m;
  while ((m = re.exec(xml))) {
    if (m[4] !== undefined) { const top = stack.at(-1); top.t = (top.t || "") + m[4]; continue; }
    if (!m[2]) continue;
    if (m[1]) { stack.pop(); continue; }
    const node = { n: m[2], c: [] }; stack.at(-1).c.push(node); if (!m[3]) stack.push(node);
  }
  return root;
}
const unesc = s => String(s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
function val(node) {                          // <value> node → JS
  const t = node.c[0]; if (!t) return unesc(node.t);
  switch (t.n) {
    case "int": case "i4": case "i8": return parseInt(t.t, 10);
    case "double": return parseFloat(t.t);
    case "boolean": return String(t.t).trim() === "1";
    case "string": return unesc(t.t);
    case "nil": return null;
    case "dateTime.iso8601": case "base64": return String(t.t || "");
    case "array": return (t.c.find(x => x.n === "data")?.c || []).map(val);
    case "struct": return Object.fromEntries(t.c.map(mm => [unesc(mm.c.find(x => x.n === "name").t), val(mm.c.find(x => x.n === "value"))]));
    default: return unesc(t.t);
  }
}
async function rpc(url, method, params) {
  const body = `<?xml version="1.0"?><methodCall><methodName>${method}</methodName><params>${params.map(p => `<param>${ser(p)}</param>`).join("")}</params></methodCall>`;
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "text/xml" }, body });
  if (r.status === 404) { const e = new Error("NOTFOUND"); e.code = 404; throw e; }
  const tree = parseXML(await r.text()), resp = tree.c.find(x => x.n === "methodResponse");
  if (!resp) throw new Error(`OpenERP answered ${r.status}`);
  const fault = resp.c.find(x => x.n === "fault");
  if (fault) { const f = val(fault.c[0]); throw new Error(String(f.faultString || "server error").split("\n").filter(Boolean).slice(-1)[0].slice(0, 300)); }
  return val(resp.c.find(x => x.n === "params").c[0].c[0]);
}

// ---------------------------------------------------------------- session (Odoo /xmlrpc/2, older OpenERP /xmlrpc)
let session = null;
function conf() {
  const s = secrets.getSettings();
  return { url: String(s.erpUrl || "").replace(/\/+$/, ""), db: s.erpDb, user: s.erpUser, pass: secrets.getSecret("erp") };
}
const NOT_SET = "OpenERP isn't connected yet: open Settings → OpenERP and enter the server address, database, username and password.";
async function login(force = false) {
  const c = conf(); if (!c.url || !c.db || !c.user || !c.pass) throw new Error(NOT_SET);
  if (session && !force && session.key === `${c.url}|${c.db}|${c.user}`) return session;
  let uid, v2 = true;
  try { uid = await rpc(`${c.url}/xmlrpc/2/common`, "authenticate", [c.db, c.user, c.pass, {}]); }
  catch (e) { if (e.code !== 404) throw e; v2 = false; uid = await rpc(`${c.url}/xmlrpc/common`, "login", [c.db, c.user, c.pass]); }
  if (!uid) throw new Error("OpenERP refused the username or password.");
  return (session = { key: `${c.url}|${c.db}|${c.user}`, uid, v2, ...c });
}
async function kw(model, method, args, kwargs = {}) {
  const s = await login();
  if (s.v2) return rpc(`${s.url}/xmlrpc/2/object`, "execute_kw", [s.db, s.uid, s.pass, model, method, args, kwargs]);
  // OpenERP 6/7: execute(db, uid, pwd, model, method, *args) — no keyword args; emulate search_read
  if (method === "search_read") {
    const ids = await rpc(`${s.url}/xmlrpc/object`, "execute", [s.db, s.uid, s.pass, model, "search", args[0] || [], 0, kwargs.limit || 80]);
    return ids.length ? rpc(`${s.url}/xmlrpc/object`, "execute", [s.db, s.uid, s.pass, model, "read", ids, kwargs.fields || []]) : [];
  }
  return rpc(`${s.url}/xmlrpc/object`, "execute", [s.db, s.uid, s.pass, model, method, ...args]);
}
async function test() { const s = await login(true); const u = await kw("res.users", "read", [[s.uid], ["name"]]); return `Connected to OpenERP database "${s.db}" as ${u[0]?.name || s.user}.`; }

// ---------------------------------------------------------------- tools
const many = (label, list, show) => new Error(`Several ${label} match: ${list.slice(0, 8).map(show).join(", ")}. Which one?`);
async function findProducts(q, limit = 10) { return kw("product.product", "search_read", [[["name", "ilike", String(q)]]], { fields: ["name", "default_code", "qty_available", "virtual_available", "list_price"], limit }); }
async function stock({ product }) {
  try {
    const p = await findProducts(product);
    return p.length ? "Stock:\n" + p.map(x => `• ${x.name}${x.default_code ? ` [${x.default_code}]` : ""}: ${x.qty_available} on hand, ${x.virtual_available} forecast, price ${x.list_price}`).join("\n") : `No product matches "${product}".`;
  } catch (e) { return e.message; }
}
async function customers({ name }) {
  try {
    const r = await kw("res.partner", "search_read", [[["name", "ilike", String(name || "")]]], { fields: ["name", "email", "phone"], limit: 10 });
    return r.length ? r.map(x => `• ${x.name}${x.email ? " | " + x.email : ""}${x.phone ? " | " + x.phone : ""}`).join("\n") : `No customer matches "${name}".`;
  } catch (e) { return e.message; }
}
const pickOne = (rows, q, label) => {
  if (!rows.length) throw new Error(`No ${label} matches "${q}".`);
  const exact = rows.filter(r => r.name.toLowerCase() === String(q).toLowerCase());
  if (exact.length === 1) return exact[0];
  if (rows.length > 1) throw many(`${label}s`, rows, r => r.name);
  return rows[0];
};
async function createOrder({ customer, lines }) {
  try {
    if (!Array.isArray(lines) || !lines.length) return "Which products and quantities?";
    const partner = pickOne(await kw("res.partner", "search_read", [[["name", "ilike", String(customer)]]], { fields: ["name"], limit: 10 }), customer, "customer");
    const resolved = [];
    for (const l of lines) {
      const q = Number(l.quantity); if (!(q > 0)) return `Quantity for ${l.product} must be more than 0.`;
      const p = pickOne(await findProducts(l.product), l.product, "product");
      resolved.push({ p, q, price: l.price !== undefined ? Number(l.price) : null });
    }
    const summary = resolved.map(x => `• ${x.q} × ${x.p.name}${x.price !== null ? ` at ${x.price}` : ` (list price ${x.p.list_price})`}${x.p.qty_available < x.q ? `  ⚠ only ${x.p.qty_available} in stock` : ""}`).join("\n");
    if (!(await H.confirm(`Create a sales order for ${partner.name}?`, summary + "\n\nIt is created as a quotation (draft); it is not confirmed.", "Create order"))) return "Not created: the user cancelled.";
    const id = await kw("sale.order", "create", [{ partner_id: partner.id, order_line: resolved.map(x => [0, 0, { product_id: x.p.id, product_uom_qty: x.q, ...(x.price !== null ? { price_unit: x.price } : {}) }]) }]);
    const [so] = await kw("sale.order", "read", [[id], ["name", "state", "amount_total"]]);
    H.log({ tool: "erp_create_sales_order", id, name: so?.name, partner: partner.name });
    return so ? `Created quotation ${so.name} for ${partner.name}, total ${so.amount_total} (verified: state ${so.state}).` : `Created order id ${id}, but couldn't read it back.`;
  } catch (e) { return e.message; }
}
async function confirmOrder({ order }) {
  try {
    const so = pickOne(await kw("sale.order", "search_read", [[["name", "ilike", String(order)]]], { fields: ["name", "state", "amount_total", "partner_id"], limit: 5 }), order, "order");
    if (!(await H.confirm(`Confirm sales order ${so.name}?`, `${Array.isArray(so.partner_id) ? so.partner_id[1] : ""} — total ${so.amount_total}`, "Confirm order"))) return "Not confirmed.";
    await kw("sale.order", "action_confirm", [[so.id]]);
    const [after] = await kw("sale.order", "read", [[so.id], ["state"]]);
    return `Order ${so.name} is now "${after.state}" (verified).`;
  } catch (e) { return /action_confirm/.test(e.message) ? "This OpenERP version confirms orders differently; please confirm it in OpenERP." : e.message; }
}
async function orders({ customer }) {
  try {
    const dom = customer ? [["partner_id.name", "ilike", String(customer)]] : [];
    const r = await kw("sale.order", "search_read", [dom], { fields: ["name", "partner_id", "state", "amount_total", "date_order"], limit: 10, order: "id desc" });
    return r.length ? r.map(x => `• ${x.name} | ${Array.isArray(x.partner_id) ? x.partner_id[1] : ""} | ${x.state} | ${x.amount_total} | ${String(x.date_order).slice(0, 10)}`).join("\n") : "No sales orders found.";
  } catch (e) { return e.message; }
}

mac.extend([
  ["erp_check_stock", "Check stock levels (on hand and forecast) of products in OpenERP/Odoo.", obj({ product: S("Product name or part of it") }, ["product"]), stock],
  ["erp_find_customer", "Find customers/partners in OpenERP.", obj({ name: S("Name") }, ["name"]), customers],
  ["erp_create_sales_order", "Create a sales quotation in OpenERP (user confirms first; not confirmed as an order).", obj({ customer: S("Customer name"), lines: { type: "array", items: { type: "object", properties: { product: { type: "string" }, quantity: { type: "number" }, price: { type: "number" } }, required: ["product", "quantity"], additionalProperties: false } } }, ["customer", "lines"]), createOrder],
  ["erp_confirm_sales_order", "Confirm a sales quotation in OpenERP (user confirms first).", obj({ order: S("Order reference, e.g. SO012") }, ["order"]), confirmOrder],
  ["erp_list_orders", "List recent sales orders (optionally for one customer).", obj({ customer: S("Optional customer") }), orders],
]);
module.exports = { test, kw, rpc, _xml: { ser, parseXML, val } };
