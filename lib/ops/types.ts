export interface CheckResult {
  key: string;
  label: string;
  ok: boolean;
  /** Urgent checks alert at any hour. Non-urgent ones wait out quiet hours. */
  urgent: boolean;
  /** One human-readable line. Never contains customer message text. */
  detail: string;
}
