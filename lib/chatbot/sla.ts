import { supabaseAdmin } from "@/lib/supabaseAdmin";

/**
 * Business-hours SLA arithmetic for sourcing requests (blueprint §5.4).
 *
 * NOT elapsed time: 5 working hours from 16:00 is 12:00 the NEXT working day,
 * not 21:00 the same evening. Working hours and whether Sunday counts are
 * app_settings, READ AT EVALUATION TIME so the owner can toggle Sunday during a
 * busy week and have it take effect immediately (no caching, no deploy).
 *
 * India has no DST, so IST is a fixed UTC+5:30 — business hours ("09:00"/"18:00")
 * are IST, and all the day/clock math below is done in IST then converted back.
 */

const IST_OFFSET_MIN = 330; // UTC+5:30

export interface SlaSettings {
  workStartMin: number;   // minutes from midnight IST
  workEndMin: number;
  sundayIsWorkingDay: boolean;
  slaHours: number;
}

const DEFAULTS: SlaSettings = { workStartMin: 9 * 60, workEndMin: 18 * 60, sundayIsWorkingDay: false, slaHours: 5 };

function parseHM(v: string | undefined, fallback: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec((v ?? "").trim());
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Reads the SLA settings fresh from app_settings (falls back to the defaults). */
export async function getSlaSettings(): Promise<SlaSettings> {
  try {
    const { data } = await supabaseAdmin
      .from("app_settings")
      .select("key, value")
      .in("key", ["work_day_start", "work_day_end", "sunday_is_working_day", "sourcing_sla_hours"]);
    const map = new Map((data ?? []).map((r: { key: string; value: string }) => [r.key, r.value]));
    return {
      workStartMin: parseHM(map.get("work_day_start"), DEFAULTS.workStartMin),
      workEndMin: parseHM(map.get("work_day_end"), DEFAULTS.workEndMin),
      sundayIsWorkingDay: (map.get("sunday_is_working_day") ?? "false").toLowerCase() === "true",
      slaHours: Number(map.get("sourcing_sla_hours")) || DEFAULTS.slaHours,
    };
  } catch {
    return DEFAULTS;
  }
}

// --- IST helpers: treat a Date as a wall clock in IST ---
function toIst(d: Date): Date {
  return new Date(d.getTime() + IST_OFFSET_MIN * 60_000);
}
function fromIst(ist: Date): Date {
  return new Date(ist.getTime() - IST_OFFSET_MIN * 60_000);
}
function istMinutesOfDay(ist: Date): number {
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}
function isWorkingDay(ist: Date, s: SlaSettings): boolean {
  const dow = ist.getUTCDay(); // 0 = Sunday
  return dow !== 0 || s.sundayIsWorkingDay;
}
function startOfNextWorkingDay(ist: Date, s: SlaSettings): Date {
  const next = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1, 0, 0, 0));
  next.setUTCMinutes(s.workStartMin);
  let guard = 0;
  while (!isWorkingDay(next, s) && guard++ < 14) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

/**
 * The business-hours deadline: `from` + slaHours of working time.
 */
export function computeDueAt(from: Date, s: SlaSettings): Date {
  let ist = toIst(from);
  // Normalise the cursor to inside working hours.
  if (!isWorkingDay(ist, s) || istMinutesOfDay(ist) >= s.workEndMin) {
    ist = startOfNextWorkingDay(ist, s);
  } else if (istMinutesOfDay(ist) < s.workStartMin) {
    ist = new Date(ist); ist.setUTCHours(0, s.workStartMin, 0, 0);
  }

  let remaining = Math.max(0, Math.round(s.slaHours * 60)); // minutes of working time
  let guard = 0;
  while (remaining > 0 && guard++ < 60) {
    const minsLeftToday = s.workEndMin - istMinutesOfDay(ist);
    if (remaining <= minsLeftToday) {
      ist = new Date(ist.getTime() + remaining * 60_000);
      remaining = 0;
    } else {
      remaining -= minsLeftToday;
      ist = startOfNextWorkingDay(ist, s);
    }
  }
  return fromIst(ist);
}

/** Milliseconds of WORKING time left until `due` (negative = overdue). */
export async function workingMsUntil(due: Date | string | null, settings?: SlaSettings): Promise<number> {
  if (!due) return 0;
  const dueDate = typeof due === "string" ? new Date(due) : due;
  const now = new Date();
  if (dueDate.getTime() <= now.getTime()) return dueDate.getTime() - now.getTime(); // already overdue (negative)
  const s = settings ?? (await getSlaSettings());
  let ist = toIst(now);
  let ms = 0;
  const dueIstMs = toIst(dueDate).getTime();
  let guard = 0;
  while (ist.getTime() < dueIstMs && guard++ < 60) {
    if (!isWorkingDay(ist, s) || istMinutesOfDay(ist) >= s.workEndMin) { ist = startOfNextWorkingDay(ist, s); continue; }
    if (istMinutesOfDay(ist) < s.workStartMin) { ist = new Date(ist); ist.setUTCHours(0, s.workStartMin, 0, 0); continue; }
    const endOfTodayMs = ist.getTime() + (s.workEndMin - istMinutesOfDay(ist)) * 60_000;
    const chunkEnd = Math.min(endOfTodayMs, dueIstMs);
    ms += chunkEnd - ist.getTime();
    ist = new Date(chunkEnd);
    if (chunkEnd === endOfTodayMs) ist = startOfNextWorkingDay(ist, s);
  }
  return ms;
}
