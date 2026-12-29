// A cart with one planted bug. "before" (the default) keeps the discount worked out when the code was
// applied, so changing a quantity leaves it stale. "?build=after" works it out again on every change.
const FIXED = new URLSearchParams(location.search).get("build") === "after";
const ITEMS = [{ name: "Trail Runner 2", price: 120, qty: 1 }, { name: "Merino Hike Sock", price: 18, qty: 3 }, { name: "Ridgeline Cap", price: 24, qty: 2 }];
const $ = id => document.getElementById(id), money = n => "$" + n.toFixed(2);
let rate = 0, frozen = 0;

function render() {
  const sub = ITEMS.reduce((s, i) => s + i.price * i.qty, 0), off = FIXED ? sub * rate : frozen;
  $("subtotal").textContent = money(sub);
  $("discount").textContent = off ? "-" + money(off) : money(0);
  $("total").textContent = money(sub - off);
  ITEMS.forEach((it, n) => { $("q" + n).textContent = it.qty; $("p" + n).textContent = money(it.price * it.qty); });
}
$("items").innerHTML = ITEMS.map((it, n) => `<li><div><b>${it.name}</b><small>${money(it.price)} each</small></div>
  <div class="step"><button aria-label="Remove one ${it.name}" data-n="${n}" data-d="-1">−</button><span id="q${n}"></span>
  <button aria-label="Add one ${it.name}" data-n="${n}" data-d="1">+</button></div><span class="price" id="p${n}"></span></li>`).join("");
$("items").onclick = e => { const b = e.target.closest("button"); if (!b) return; const it = ITEMS[b.dataset.n]; it.qty = Math.max(0, it.qty + +b.dataset.d); render(); };
$("promo").onsubmit = async e => {
  e.preventDefault();
  $("status").textContent = "Checking code…"; $("status").className = "busy";
  await new Promise(r => setTimeout(r, 3000));      // a slow promo service
  rate = 0.2; frozen = ITEMS.reduce((s, i) => s + i.price * i.qty, 0) * rate;
  $("status").textContent = "TRAIL20 applied: 20% off"; $("status").className = "ok";
  render();
};
render();
