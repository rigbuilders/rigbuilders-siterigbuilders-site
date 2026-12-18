import { getWhatsAppConfig } from "./config";
import { getFromGraphApi, graphApiUrl, postToGraphApi } from "./adapters/meta-graph-client";

/**
 * Starting a WhatsApp conversation with someone who hasn't messaged us.
 *
 * THE RULE THIS WHOLE FILE EXISTS FOR
 *
 * WhatsApp will not let a business send whatever it likes to an arbitrary
 * number. Free-form messages only work inside the 24-hour "customer service
 * window", which opens when the customer messages us and closes 24 hours
 * after their most recent message. Outside that window — and to a number that
 * has never written to us at all — the only thing Meta will deliver is a
 * pre-approved Message Template, billed per send.
 *
 * This is Meta policy, not a limitation of our code, and no amount of
 * engineering gets around it. What we can do is make it visible: show the
 * admin which mode a conversation is in before they type, rather than letting
 * them write a paragraph and discover on send that it was never deliverable.
 *
 * Templates are written and submitted in Meta Business Manager, reviewed by
 * Meta, and only then usable here. We can fill their placeholders; we cannot
 * change their wording at send time.
 */

// The window itself lives in reply-window.ts — getReplyWindow(),
// isOutsideWindowError() and outsideWindowMessage(). Deliberately not
// reimplemented here: two places deciding whether a message is deliverable
// would eventually disagree, and the disagreement would show up as a customer
// who was never answered.

/**
 * Indian mobile number in the form the Graph API wants: digits only, country
 * code included, no "+".
 *
 * Accepts what a person actually types — "+91 98765 43210", "098765-43210",
 * "9876543210" — because the alternative is an admin being told their own
 * customer's number is invalid.
 *
 * Returns null rather than guessing when the input isn't a plausible number.
 * Sending a template to a wrong number costs money and reaches a stranger.
 */
export function normalisePhone(input: string): string | null {
  const digits = (input || "").replace(/\D/g, "");
  if (!digits) return null;

  // Bare 10-digit Indian mobile → prefix 91.
  if (/^[6-9]\d{9}$/.test(digits)) return `91${digits}`;
  // Already has the country code.
  if (/^91[6-9]\d{9}$/.test(digits)) return digits;
  // Trunk prefix, as written on a business card: 0 98765 43210.
  if (/^0[6-9]\d{9}$/.test(digits)) return `91${digits.slice(1)}`;
  // Some other country — accept a plausible international length rather than
  // refusing, since we do sell to people who aren't in India.
  if (digits.length >= 11 && digits.length <= 15) return digits;

  return null;
}

export interface WhatsAppTemplate {
  name: string;
  language: string;
  status: string;
  category: string;
  /** The body text, placeholders included, so the admin can see what they're sending. */
  body: string;
  /** How many {{n}} placeholders the body has. */
  variableCount: number;
}

interface GraphTemplateComponent {
  type?: string;
  text?: string;
}

interface GraphTemplate {
  name?: string;
  language?: string;
  status?: string;
  category?: string;
  components?: GraphTemplateComponent[];
}

/**
 * Lists the templates Meta has approved, so the admin picks from reality
 * rather than typing a name and hoping.
 *
 * Needs WA_BUSINESS_ACCOUNT_ID (the WhatsApp Business Account id, which is
 * NOT the phone number id we already have). Without it this returns an empty
 * list and the UI falls back to a free-text template name — degraded, but
 * still usable, which beats the feature vanishing.
 */
export async function listApprovedTemplates(): Promise<WhatsAppTemplate[]> {
  const wabaId = process.env.WA_BUSINESS_ACCOUNT_ID?.trim();
  const config = getWhatsAppConfig();
  if (!wabaId || !config) return [];

  try {
    const result = (await getFromGraphApi(
      graphApiUrl(`${wabaId}/message_templates?limit=100&fields=name,language,status,category,components`),
      { Authorization: `Bearer ${config.accessToken}` }
    )) as { data?: GraphTemplate[] };

    // Meta's API says APPROVED; WhatsApp Manager shows the same template as
    // "Active – Quality pending" until it has enough sends to be rated. Accept
    // both spellings rather than risk an empty dropdown for a template the
    // owner can plainly see is live in the console.
    return (result?.data ?? [])
      .filter((t) => ["APPROVED", "ACTIVE"].includes((t.status ?? "").toUpperCase()))
      .map((t) => {
        const body = t.components?.find((c) => (c.type ?? "").toUpperCase() === "BODY")?.text ?? "";
        return {
          name: t.name ?? "",
          language: t.language ?? "en",
          status: t.status ?? "",
          category: t.category ?? "",
          body,
          variableCount: new Set(body.match(/\{\{\d+\}\}/g) ?? []).size,
        };
      })
      .filter((t) => t.name);
  } catch (err) {
    console.error(`[chatbot:outbound] template list failed: ${(err as Error).message}`);
    return [];
  }
}

/**
 * Renders a template body the way Meta will, for the confirmation step.
 *
 * Worth the few lines: a template send costs money and cannot be unsent, and
 * "{{1}}" left unfilled in a message to a customer looks like a broken robot.
 */
export function previewTemplate(body: string, variables: string[]): string {
  return body.replace(/\{\{(\d+)\}\}/g, (_match, index) => {
    const value = variables[Number(index) - 1];
    return value?.trim() ? value : `{{${index}}}`;
  });
}

/**
 * Sends an approved template. `variables` fill {{1}}, {{2}} … in order.
 *
 * Throws on failure rather than returning false: the caller is a human who
 * pressed Send and is waiting to be told whether it worked. Meta's error text
 * is passed through because it is genuinely informative here — it names the
 * template, the parameter count, or the policy that blocked it.
 */
export async function sendWhatsAppTemplate(params: {
  to: string;
  templateName: string;
  language?: string;
  variables?: string[];
}): Promise<void> {
  const config = getWhatsAppConfig();
  if (!config) throw new Error("WhatsApp is not configured (WA_PHONE_ID / WHATSAPP_ACCESS_TOKEN missing)");

  const to = normalisePhone(params.to);
  if (!to) throw new Error(`"${params.to}" doesn't look like a valid phone number`);

  const variables = (params.variables ?? []).filter((v) => v !== undefined);

  await postToGraphApi(
    graphApiUrl(`${config.phoneId}/messages`),
    {
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: params.templateName,
        language: { code: params.language?.trim() || "en" },
        ...(variables.length
          ? {
              components: [
                {
                  type: "body",
                  parameters: variables.map((text) => ({ type: "text", text })),
                },
              ],
            }
          : {}),
      },
    },
    { Authorization: `Bearer ${config.accessToken}` }
  );
}
