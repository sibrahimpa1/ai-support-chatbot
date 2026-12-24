import { ArrowRight, Headset, MessageCircle } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Mark } from "../Mark";
import { demo } from "../runtime";
import ChatWidget, { savedChat, type Question } from "../widget/ChatWidget";

type Category = "Camping" | "Hiking" | "Paddling" | "Apparel";

/* Drawings, so nothing pretends to be a product photo. */
const TENT = <><path d="M14 80 62 20l44 60z" fill="#ea7a35" /><path d="M62 20 14 80h30z" fill="#f59a56" /><path d="M62 20 46 80h30z" fill="#7a3411" /><path d="M62 20 76 80h30z" fill="#d9641f" /><path d="M62 20v-6M62 20l-18 60" stroke="#fff3e6" strokeWidth="1.6" strokeLinecap="round" /><path d="m14 80-6 4M106 80l6 4" stroke="#7a8a80" strokeWidth="1.6" strokeLinecap="round" /></>;
const PACK = <><path d="M47 26c0-16 26-16 26 0" stroke="#14532d" strokeWidth="5" fill="none" /><rect x="34" y="24" width="52" height="62" rx="15" fill="#22a052" /><path d="M34 39c0-8 7-15 15-15h22c8 0 15 7 15 15v5H34z" fill="#15803d" /><rect x="42" y="54" width="36" height="24" rx="7" fill="#15803d" /><path d="M42 62h36" stroke="#bbf7d0" strokeWidth="2" /><rect x="29" y="52" width="6" height="24" rx="3" fill="#14532d" /><rect x="85" y="52" width="6" height="24" rx="3" fill="#14532d" /><path d="M54 44v6M66 44v6" stroke="#fcd34d" strokeWidth="3" strokeLinecap="round" /></>;
const JACKET = <><path d="M44 20 24 32 14 62l12 5 8-14v33h52V53l8 14 12-5-10-30-20-12-16 8z" fill="#2f80c2" /><path d="M60 28v58h26V53l8 14 12-5-10-30-20-12z" fill="#2569a3" /><path d="M46 19c4-7 24-7 28 0l-14 12z" fill="#153f66" /><path d="M60 31v55" stroke="#e0f0fd" strokeWidth="2" strokeDasharray="3 2" /><path d="M40 66h12M68 66h12" stroke="#cfe6fa" strokeWidth="2.4" strokeLinecap="round" /></>;
const BOOT = <><path d="M40 16h28v32l20 8c10 4 12 10 12 20H38z" fill="#b97a43" /><path d="M40 16h28v10H40z" fill="#8a5528" /><path d="M68 48l20 8c10 4 12 10 12 20H74c0-12-2-20-6-28z" fill="#a0652f" /><path d="M34 76h68v6c0 2-1 4-4 4H38c-3 0-4-2-4-4z" fill="#3b2a1c" /><path d="M54 32h14M54 40h14M56 48h14" stroke="#ffe9cc" strokeWidth="3" strokeLinecap="round" /></>;
const KAYAK = <><path d="M4 58c32-20 80-20 112 0-32 18-80 18-112 0z" fill="#ef4444" /><path d="M4 58c32 6 80 6 112 0-32 18-80 18-112 0z" fill="#b91c1c" /><ellipse cx="60" cy="53" rx="17" ry="5.5" fill="#4c1010" /><path d="m28 22 64 58" stroke="#334155" strokeWidth="3" strokeLinecap="round" /><path d="m20 14 13 9-5 6-11-11zM100 88l-13-9 5-6 11 11z" fill="#fbbf24" /><path d="M10 78c8-5 14 5 22 0s14 5 22 0 14 5 22 0 14 5 22 0" stroke="#7cc7d8" strokeWidth="2" fill="none" strokeLinecap="round" /></>;
const LAMP = <><path d="M12 50c10-30 86-30 96 0" stroke="#334155" strokeWidth="9" fill="none" strokeLinecap="round" /><path d="M30 34c16-9 44-9 60 0" stroke="#64748b" strokeWidth="2" fill="none" /><rect x="38" y="34" width="44" height="32" rx="11" fill="#f59e0b" /><circle cx="60" cy="50" r="11" fill="#fffbeb" /><circle cx="60" cy="50" r="6" fill="#fde68a" /><path d="m46 72-8 14M60 74v14M74 72l8 14" stroke="#fcd34d" strokeWidth="3" strokeLinecap="round" /></>;
const STOVE = <><rect x="40" y="54" width="40" height="32" rx="9" fill="#0e9aa7" /><path d="M40 66h40v11c0 5-4 9-9 9H49c-5 0-9-4-9-9z" fill="#0b7a85" /><path d="M52 54V42h16v12" fill="#64748b" /><path d="M32 40h56M38 40l6-6M82 40l-6-6" stroke="#334155" strokeWidth="4" strokeLinecap="round" /><path d="M60 36c-10-2-9-12-3-20 1 5 5 5 5 9 2-1 3-3 3-5 6 8 4 15-5 16z" fill="#f97316" /><path d="M60 35c-4-1-4-6 0-9 4 3 4 8 0 9z" fill="#fde047" /></>;
const BAG = <><path d="M36 26c0-12 48-12 48 0l-3 48c-1 9-8 13-21 13s-20-4-21-13z" fill="#65a30d" /><path d="M60 17c13 0 24 3 24 9l-3 48c-1 9-8 13-21 13z" fill="#4d7c0f" /><path d="M43 28c0-6 34-6 34 0 0 9-6 15-17 15s-17-6-17-15z" fill="#fef3c7" /><path d="M41 54h38M42 68h36" stroke="#a3e635" strokeWidth="2" /><path d="M60 43v44" stroke="#ecfccb" strokeWidth="2" strokeDasharray="3 2" /></>;

const PRODUCTS: { name: string; price: string; category: Category; art: ReactNode; ground: string }[] = [
  { name: "Ridgeline 2P Tent", price: "$249", category: "Camping", art: TENT, ground: "#fff0e2" },
  { name: "Cascade 45L Backpack", price: "$179", category: "Hiking", art: PACK, ground: "#def7e6" },
  { name: "Summit Rain Jacket", price: "$159", category: "Apparel", art: JACKET, ground: "#e2f0fb" },
  { name: "Basecamp Hiking Boots", price: "$189", category: "Hiking", art: BOOT, ground: "#faeddd" },
  { name: "Drift Inflatable Kayak", price: "$499", category: "Paddling", art: KAYAK, ground: "#dff4f7" },
  { name: "Alpine Sleeping Bag", price: "$229", category: "Camping", art: BAG, ground: "#eef8d6" },
  { name: "Ember Headlamp", price: "$48", category: "Hiking", art: LAMP, ground: "#fdf3d3" },
  { name: "Trail Stove", price: "$69", category: "Camping", art: STOVE, ground: "#ddf4f3" },
];
const CATEGORIES: Category[] = ["Camping", "Hiking", "Paddling", "Apparel"];

/** A fictional store that shows the widget where customers meet it. */
export default function Storefront() {
  const [category, setCategory] = useState<Category | null>(null);
  const [chatting, setChatting] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const navigate = useNavigate();
  const ask = useCallback((text: string) => setQuestion((q) => ({ text, at: (q?.at ?? 0) + 1 })), []);
  return (
    <div className="min-h-full">
      <header className="sticky top-2 z-30 mx-2 mt-2 flex items-center gap-3 rounded-[20px] border border-line bg-white p-2 shadow-card md:top-3 md:mx-4 md:mt-3 lg:mx-8">
        <button className="flex items-center gap-2.5 rounded-xl text-base font-semibold tracking-tight" onClick={() => setCategory(null)}>
          <span className="fresh grid h-9 w-9 place-items-center rounded-xl text-white shadow-accent"><Mark size={20} /></span> Fernway
        </button>
        <nav aria-label="Categories" className="mx-auto flex gap-0.5 max-md:hidden"><Categories value={category} onChange={setCategory} /></nav>
        <Link
          to="/dashboard/overview"
          className="btn max-md:ml-auto"
          onClick={(e) => {
            // In the live demo the visitor is on both sides: open the chat they just had.
            const chat = demo && savedChat();
            if (!chat || e.metaKey || e.ctrlKey || e.shiftKey) return;
            e.preventDefault();
            navigate(`/dashboard/conversations/${chat.id}`);
          }}
        >
          <Headset size={16} aria-hidden="true" /> Support workspace
        </Link>
      </header>
      <main className={`px-4 pt-5 pb-28 transition-[padding] md:px-4 lg:px-8 ${chatting ? "lg:pr-[452px]" : ""}`}>
        <div className="mx-auto max-w-[1336px]">
          <section className="hero flex min-h-52 items-center p-7 sm:p-10">
            <div className="relative z-10 max-w-md">
              <h1 className="!text-[32px] sm:!text-[40px]">{category ? HEADLINE[category] : "Ready for the first snow"}</h1>
              <p className="mt-2 text-base">Free returns for 60 days</p>
              <button className="btn btn-white mt-6" onClick={() => ask("Do you ship to Canada?")}>Ask about shipping <ArrowRight size={16} aria-hidden="true" /></button>
            </div>
            <Scene faint={chatting} />
          </section>
          <nav aria-label="Categories" className="mt-4 -mx-4 flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] md:hidden"><Categories value={category} onChange={setCategory} /></nav>
          <ul className={`mt-5 grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-3 ${chatting ? "lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" : "lg:grid-cols-4"}`}>
            {PRODUCTS.filter((p) => !category || p.category === category).map((p) => (
              <li key={p.name} className="card group p-2.5 transition-shadow hover:shadow-float">
                <div className="grid place-items-center rounded-[14px] py-6 sm:py-8" style={{ backgroundColor: p.ground }}>
                  <svg viewBox="0 0 120 100" className="w-3/5 max-w-40 transition-transform duration-200 group-hover:-translate-y-1" aria-hidden="true">
                    <ellipse cx="60" cy="90" rx="44" ry="4" fill="#101a14" opacity="0.1" />{p.art}
                  </svg>
                </div>
                <div className="flex items-end gap-2 p-2.5 pt-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="leading-5 font-semibold">{p.name}</p>
                    <p className="mt-0.5 text-muted tabular-nums">{p.price}</p>
                  </div>
                  <button className="btn btn-sm btn-icon rounded-full text-accent-ink hover:bg-soft" aria-label={`Ask about the ${p.name}`} title="Ask about it" onClick={() => ask(`I have a question about the ${p.name}: `)}>
                    <MessageCircle size={16} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-10 text-xs text-muted">
            Demo store. Fernway is fictional. <a className="link" href="https://github.com/sibrahimpa1/ai-support-chatbot">Source on GitHub</a>
          </p>
        </div>
      </main>
      <ChatWidget defaultOpen={demo !== null && window.innerWidth >= 1000} question={question} onOpenChange={setChatting} />
    </div>
  );
}

const HEADLINE: Record<Category, string> = {
  Camping: "Sleep well outside",
  Hiking: "Made for long trails",
  Paddling: "Out on the water",
  Apparel: "Dry in any weather",
};

function Categories({ value, onChange }: { value: Category | null; onChange: (c: Category | null) => void }) {
  return [null, ...CATEGORIES].map((c) => (
    <button
      key={c ?? "all"}
      aria-pressed={value === c}
      onClick={() => onChange(c)}
      className={`h-10 shrink-0 rounded-full px-4 font-medium transition-colors ${value === c ? "brand text-white" : "text-muted hover:bg-ink/5 hover:text-ink"}`}
    >
      {c ?? "All gear"}
    </button>
  ));
}

/** Hills, a tent and a moon at the edge of the banner. */
function Scene({ faint }: { faint: boolean }) {
  return (
    <svg viewBox="0 0 420 220" preserveAspectRatio="xMaxYMax slice" className={`absolute inset-y-0 right-0 h-full w-3/5 max-sm:opacity-10 ${faint ? "lg:max-xl:opacity-10" : ""}`} aria-hidden="true">
      <circle cx="356" cy="94" r="17" fill="#f0fdf4" opacity="0.9" />
      <path d="M60 220 190 78l50 58 44-40 136 124z" fill="#0c5a2a" opacity="0.55" />
      <path d="m190 78 22 26-14-4-10 10-12-6-8 6zM284 96l24 22-14-2-10 8-14-8z" fill="#f0fdf4" opacity="0.85" />
      <path d="M0 220c70-46 150-52 230-30s130 0 190-22v52z" fill="#0f6a31" />
      <path d="M120 220c70-26 150-22 300-14v14z" fill="#15803d" />
      <g transform="translate(262 116) scale(0.9)">{TENT}</g>
      {[[96, 176], [120, 184], [232, 176], [392, 170]].map(([x, y]) => (
        <path key={x} d={`M${x} ${y}l-11 18h7l-9 16h26l-9-16h7z`} fill="#0a4a22" />
      ))}
    </svg>
  );
}
