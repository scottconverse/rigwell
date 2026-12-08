export const ROLES = ["Engineering", "Product", "Design", "Finance", "Marketing", "Sales", "Operations", "Founder", "Something else"] as const;
export type Role = (typeof ROLES)[number];

export interface WsTemplate { name: string; summary: string; art: string; roles: Role[] }

export const TEMPLATES: WsTemplate[] = [
  {
    name: "Client Engagement",
    summary: "Plan and run an ongoing piece of work for a client.",
    art: `<circle cx="22" cy="22" r="11"/><circle cx="62" cy="22" r="11" stroke="var(--accent)"/><path d="M33 22h18"/><path d="M45 17l6 5-6 5" stroke="var(--accent)"/>`,
    roles: ["Sales", "Operations"],
  },
  {
    name: "Security Check-up",
    summary: "Review a project for common security weaknesses.",
    art: `<rect x="26" y="18" width="32" height="22" rx="3"/><path d="M33 18v-5a9 9 0 0 1 18 0v5"/><circle cx="42" cy="29" r="3" stroke="var(--accent)"/><path d="M42 32v4" stroke="var(--accent)"/><path d="M6 8l6 0M72 8l6 0"/>`,
    roles: ["Engineering", "Operations"],
  },
  {
    name: "Product From Scratch",
    summary: "Plan and build a new product with a team of agents.",
    art: `<path d="M8 36h68"/><rect x="12" y="24" width="14" height="12" rx="1"/><rect x="32" y="16" width="14" height="20" rx="1"/><rect x="52" y="6" width="14" height="30" rx="1" stroke="var(--accent)"/>`,
    roles: ["Product", "Engineering", "Founder"],
  },
  {
    name: "Market and Competitor Study",
    summary: "Survey the market, competitors and pricing, then test how the product is positioned.",
    art: `<circle cx="36" cy="20" r="13"/><path d="M46 30l16 10"/><path d="M28 24l5-6 4 3 5-7" stroke="var(--accent)"/>`,
    roles: ["Product", "Marketing", "Sales", "Founder"],
  },
  {
    name: "Business Operations Setup",
    summary: "Set up the routines and tools that keep a company running.",
    art: `<rect x="6" y="6" width="22" height="14" rx="2"/><rect x="34" y="6" width="22" height="14" rx="2" stroke="var(--accent)"/><rect x="62" y="6" width="16" height="14" rx="2"/><path d="M17 20v8h50v-8M42 28v10"/><rect x="30" y="38" width="24" height="5" rx="1"/>`,
    roles: ["Operations", "Finance", "Founder"],
  },
  {
    name: "Bug Hunt and Fix",
    summary: "Find, reproduce and fix bugs in a codebase, with a test for each fix.",
    art: `<circle cx="30" cy="17" r="11"/><path d="M38 25l12 10" stroke="var(--accent)"/><path d="M24 17h12M30 11v12"/><path d="M58 14h8M58 22h8M56 30h8"/>`,
    roles: ["Engineering"],
  },
  {
    name: "Code Cleanup",
    summary: "Find dead code, duplication and outdated dependencies, then clean them up safely.",
    art: `<path d="M22 10L10 22l12 12"/><path d="M62 10l12 12-12 12"/><path d="M34 32l6-20" stroke="var(--accent)"/><rect x="40" y="24" width="18" height="12" rx="2"/><path d="M49 24v-6"/>`,
    roles: ["Engineering"],
  },
  {
    name: "Feature Spec",
    summary: "Turn an idea into a written spec with user stories, scope and acceptance checks.",
    art: `<rect x="24" y="4" width="36" height="36" rx="3"/><path d="M32 14h10M32 22h10M32 30h6"/><path d="M52 26l3 3 6-7" stroke="var(--accent)"/>`,
    roles: ["Product"],
  },
  {
    name: "User Research Synthesis",
    summary: "Sort interview notes and feedback into themes, needs and next steps.",
    art: `<path d="M10 8h26v14H20l-6 5v-5H10z"/><path d="M48 16h26v14H56l-6 5v-5H48z" stroke="var(--accent)"/><path d="M26 32h28"/>`,
    roles: ["Product", "Design"],
  },
  {
    name: "Design Review",
    summary: "Review screens or a site for clarity, consistency and accessibility.",
    art: `<path d="M8 22s12-14 34-14 34 14 34 14-12 14-34 14S8 22 8 22z"/><circle cx="42" cy="22" r="7"/><path d="M54 36l4 4 8-9" stroke="var(--accent)"/>`,
    roles: ["Design"],
  },
  {
    name: "Design System Audit",
    summary: "Collect the colors, type and components in use, then propose one consistent set.",
    art: `<rect x="8" y="8" width="14" height="14" rx="2"/><rect x="28" y="8" width="14" height="14" rx="2" stroke="var(--accent)"/><rect x="48" y="8" width="14" height="14" rx="2"/><rect x="8" y="28" width="14" height="10" rx="2"/><path d="M32 38h44M32 30h26"/>`,
    roles: ["Design"],
  },
  {
    name: "Landing Page",
    summary: "Plan, write and build a landing page for a product or offer.",
    art: `<rect x="10" y="6" width="64" height="34" rx="3"/><path d="M10 14h64"/><circle cx="17" cy="10" r="1.4"/><circle cx="23" cy="10" r="1.4"/><path d="M18 22h26M18 28h18"/><rect x="52" y="20" width="14" height="12" rx="2" stroke="var(--accent)"/>`,
    roles: ["Design", "Marketing"],
  },
  {
    name: "Budget and Forecast",
    summary: "Build a budget and a simple forecast from your numbers, with clear assumptions.",
    art: `<path d="M8 38h68"/><rect x="14" y="24" width="10" height="14" rx="1"/><rect x="30" y="18" width="10" height="20" rx="1"/><rect x="46" y="10" width="10" height="28" rx="1" stroke="var(--accent)"/><path d="M14 20l16-5 16-6 14-3" stroke="var(--accent)"/>`,
    roles: ["Finance", "Founder"],
  },
  {
    name: "Expense Review",
    summary: "Sort spending into categories, flag unusual items and find savings.",
    art: `<path d="M28 4h28v34l-7-4-7 4-7-4-7 4z"/><path d="M36 14h12M36 21h12M36 28h7"/><circle cx="58" cy="30" r="8" stroke="var(--accent)"/><path d="M64 36l8 6" stroke="var(--accent)"/>`,
    roles: ["Finance", "Operations"],
  },
  {
    name: "Content Plan",
    summary: "Plan a calendar of posts, articles and emails around one clear goal.",
    art: `<rect x="10" y="10" width="64" height="28" rx="3"/><path d="M10 18h64M22 6v8M62 6v8"/><rect x="20" y="24" width="8" height="7" rx="1"/><rect x="36" y="24" width="8" height="7" rx="1" stroke="var(--accent)"/><rect x="52" y="24" width="8" height="7" rx="1"/>`,
    roles: ["Marketing"],
  },
  {
    name: "Launch Campaign",
    summary: "Plan and write the messages, channels and timeline for a launch.",
    art: `<path d="M14 20l34-12v26L14 24z"/><path d="M14 20v6"/><path d="M22 26v8a5 5 0 0 0 10 0v-6"/><path d="M56 14l8-6M58 22h12M56 30l8 6" stroke="var(--accent)"/>`,
    roles: ["Marketing", "Sales"],
  },
  {
    name: "Sales Outreach",
    summary: "Research target customers and draft personal outreach for each one.",
    art: `<rect x="10" y="10" width="42" height="28" rx="3"/><path d="M10 14l21 13 21-13"/><path d="M60 22h14M68 16l6 6-6 6" stroke="var(--accent)"/>`,
    roles: ["Sales"],
  },
  {
    name: "Client Proposal",
    summary: "Draft a client proposal with scope, timeline and price.",
    art: `<path d="M22 4h32l8 8v28H22z"/><path d="M54 4v8h8"/><path d="M30 20h20M30 27h20"/><path d="M30 34c4-4 8 4 12 0s6 2 10-2" stroke="var(--accent)"/>`,
    roles: ["Sales"],
  },
  {
    name: "Process Guides",
    summary: "Write clear step-by-step guides for how work gets done.",
    art: `<rect x="6" y="16" width="16" height="12" rx="2"/><rect x="34" y="16" width="16" height="12" rx="2" stroke="var(--accent)"/><rect x="62" y="16" width="16" height="12" rx="2"/><path d="M22 22h12M50 22h12"/>`,
    roles: ["Operations"],
  },
];

/** Cards for one role, in TEMPLATES order. "Something else" gets every card. */
export function templatesFor(role: Role): WsTemplate[] {
  if (role === "Something else") return TEMPLATES;
  return TEMPLATES.filter((t) => t.roles.includes(role));
}

const ROLE_KEY = "rigwell.workstreamRole";

export function loadRole(): Role {
  try {
    const r = localStorage.getItem(ROLE_KEY);
    return (ROLES as readonly string[]).includes(r ?? "") ? (r as Role) : "Founder";
  } catch {
    return "Founder";
  }
}

export function saveRole(r: Role): void {
  try { localStorage.setItem(ROLE_KEY, r); } catch { /* ignore */ }
}

/** First message for the lead session. template undefined = blank workstream. */
export function draftFor(name: string, role: Role, template?: WsTemplate): string {
  const head = `Propose a Workstream named "${name.trim()}". My role: ${role}. Goal: `;
  return template ? `${head}${template.summary.charAt(0).toLowerCase()}${template.summary.slice(1)} Plan the members and their roles, then ask me to approve.` : head;
}

export function homeRoute(folder: string, draft: string, machine?: string): string {
  const qs = `folder=${encodeURIComponent(folder)}&draft=${encodeURIComponent(draft)}`;
  return machine ? `/?${qs}&machine=${encodeURIComponent(machine)}` : `/?${qs}`;
}
