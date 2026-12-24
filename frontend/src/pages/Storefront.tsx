import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Mark } from "../Mark";
import { demo } from "../runtime";
import ChatWidget, { savedChat } from "../widget/ChatWidget";

type Category = "Camping" | "Hiking" | "Paddling" | "Apparel";

/* Flat drawings in the store's own colours, so nothing pretends to be a product photo. */
const TENT = <><path d="M12 78 60 22l48 56z" fill="#c4682d" /><path d="M60 22 42 78h36z" fill="#8f4519" /><path d="M60 22v56" stroke="#f1e3d2" strokeWidth="2" /></>;
const PACK = <><rect x="36" y="26" width="48" height="58" rx="12" fill="#2f6b4c" /><rect x="42" y="52" width="36" height="24" rx="5" fill="#1f4c35" /><path d="M48 26c0-14 24-14 24 0" stroke="#1f4c35" strokeWidth="5" fill="none" /><path d="M36 40h48" stroke="#e2c28a" strokeWidth="3" /></>;
const JACKET = <><path d="m44 20-24 14 8 24 10-5v33h44V53l10 5 8-24-24-14-16 9z" fill="#2d5f80" /><path d="M60 29v57" stroke="#d7e3ea" strokeWidth="2" /><path d="m44 20 16 9 16-9-16-4z" fill="#1c4159" /></>;
const BOOT = <><path d="M40 18h26v32l22 10c8 4 8 12 8 16H40z" fill="#7d5a3a" /><path d="M36 76h62v8H36z" fill="#3a2a1b" /><path d="M50 28h16M50 37h16M52 46h14" stroke="#e8d9c4" strokeWidth="3" /></>;
const KAYAK = <><path d="M6 56c30-18 78-18 108 0-30 16-78 16-108 0z" fill="#b8402f" /><ellipse cx="60" cy="54" rx="15" ry="5" fill="#5f1d14" /><path d="m30 24 60 56" stroke="#3a4a40" strokeWidth="3" /></>;
const LAMP = <><path d="M18 46c10-22 74-22 84 0" stroke="#3a4a40" strokeWidth="7" fill="none" /><rect x="42" y="36" width="36" height="28" rx="8" fill="#d79a2b" /><circle cx="60" cy="50" r="8" fill="#fff3cf" /></>;
const STOVE = <><rect x="42" y="52" width="36" height="32" rx="6" fill="#3f6f8a" /><path d="M50 52V40h20v12" fill="#52615a" /><path d="M36 38h48" stroke="#2c3731" strokeWidth="5" /><path d="M54 34c-5-8 6-10 4-18 8 6 12 12 6 18z" fill="#d7782b" /></>;
const BAG = <><path d="M38 20h44c6 14 4 48-6 66H44c-10-18-12-52-6-66z" fill="#4f6b2f" /><path d="M46 20c0 10 28 10 28 0" fill="#33471c" /><path d="M60 34v50" stroke="#dbe3c4" strokeWidth="2" /></>;

const PRODUCTS: { name: string; price: string; category: Category; art: ReactNode; ground: string }[] = [
  { name: "Ridgeline 2P Tent", price: "$249", category: "Camping", art: TENT, ground: "#f0e9df" },
  { name: "Cascade 45L Backpack", price: "$179", category: "Hiking", art: PACK, ground: "#e5ece4" },
  { name: "Summit Rain Jacket", price: "$159", category: "Apparel", art: JACKET, ground: "#e4eaee" },
  { name: "Basecamp Hiking Boots", price: "$189", category: "Hiking", art: BOOT, ground: "#efeae2" },
  { name: "Drift Inflatable Kayak", price: "$499", category: "Paddling", art: KAYAK, ground: "#e3ebeb" },
  { name: "Alpine Sleeping Bag", price: "$229", category: "Camping", art: BAG, ground: "#ebeee2" },
  { name: "Ember Headlamp", price: "$48", category: "Hiking", art: LAMP, ground: "#f1ecdd" },
  { name: "Trail Stove", price: "$69", category: "Camping", art: STOVE, ground: "#e8ebe9" },
];
const CATEGORIES: Category[] = ["Camping", "Hiking", "Paddling", "Apparel"];

/** A fictional store that shows the widget where customers meet it. */
export default function Storefront() {
  const [category, setCategory] = useState<Category | null>(null);
  const navigate = useNavigate();
  return (
    <div className="min-h-full bg-white text-base">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-8 gap-y-2 px-4 py-4 sm:px-6">
          <button className="flex items-center gap-2 text-lg font-semibold text-pine-dark" onClick={() => setCategory(null)}>
            <Mark size={24} /> Fernway Outdoor
          </button>
          <nav aria-label="Categories" className="order-last -mx-2 flex w-full gap-1 sm:order-none sm:w-auto">
            {CATEGORIES.map((c) => (
              <button
                key={c}
                aria-pressed={category === c}
                onClick={() => setCategory(category === c ? null : c)}
                className={`rounded-md px-2 py-1 ${category === c ? "font-semibold text-ink" : "text-muted hover:text-ink"}`}
              >
                {c}
              </button>
            ))}
          </nav>
          <Link
            to="/dashboard/inbox"
            className="btn ml-auto"
            onClick={(e) => {
              // In the live demo the visitor is on both sides: open the chat they just had.
              const chat = demo && savedChat();
              if (!chat || e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              navigate(`/dashboard/conversations/${chat.id}`);
            }}
          >
            Support workspace
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 pt-8 pb-28 sm:px-6">
        <h1 className="mb-5 text-xl font-semibold">{category ?? "Winter gear"}</h1>
        <ul className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-3 lg:grid-cols-4">
          {PRODUCTS.filter((p) => !category || p.category === category).map((p) => (
            <li key={p.name}>
              <div className="rounded-lg p-5" style={{ backgroundColor: p.ground }}>
                <svg viewBox="0 0 120 100" className="mx-auto w-full max-w-40" aria-hidden="true">{p.art}</svg>
              </div>
              <p className="mt-2.5 leading-5 font-medium">{p.name}</p>
              <p className="tabular-nums text-muted">{p.price}</p>
            </li>
          ))}
        </ul>
        <p className="mt-14 text-sm text-muted">
          Demo store. Fernway is fictional. <a className="link" href="https://github.com/sibrahimpa1/ai-support-chatbot">Source on GitHub</a>
        </p>
      </main>
      <ChatWidget defaultOpen={demo !== null && window.innerWidth >= 1000} />
    </div>
  );
}
