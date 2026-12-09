import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const inputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "An IANA time zone name such as \"Asia/Karachi\", \"Europe/London\" or \"America/New_York\". Leave it out to get UTC.",
    ),
});

const outputSchema = z.object({
  timezone: z.string().describe("The IANA time zone the time is shown in."),
  localTime: z.string().describe("The current date and time in that time zone, in readable form."),
  utcOffset: z.string().describe("The zone's offset from UTC right now, for example \"GMT+5\"."),
  isoUtc: z.string().describe("The same instant as an ISO 8601 timestamp in UTC."),
});

/** Returns a formatter, or null when the runtime does not know the time zone. */
function formatterFor(timeZone: string, timeZoneName?: "shortOffset"): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      dateStyle: timeZoneName ? undefined : "full",
      timeStyle: timeZoneName ? undefined : "long",
      timeZoneName,
    });
  } catch {
    // Intl throws a RangeError for an unknown zone such as "Mars/Olympus".
    return null;
  }
}

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time, in UTC or in a given IANA time zone. Use this whenever the user asks what time or date it is, here or somewhere else. Convert a city to its IANA zone yourself (Karachi is \"Asia/Karachi\").",
      inputSchema,
      outputSchema,
      // Read-only and local: it only reads the clock.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const timeZone = timezone ?? "UTC";
      const full = formatterFor(timeZone);
      const offset = formatterFor(timeZone, "shortOffset");

      if (!full || !offset) {
        // A clear, recoverable error: the model can fix the input and call again.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${timeZone}" is not a known IANA time zone. Use a name like "Asia/Karachi" or "Europe/London", or leave timezone out for UTC.`,
            },
          ],
        };
      }

      const now = new Date();
      const output = {
        timezone: timeZone,
        localTime: full.format(now),
        utcOffset: offset.formatToParts(now).find((p) => p.type === "timeZoneName")?.value ?? "",
        isoUtc: now.toISOString(),
      };
      // For UTC the formatted time already ends in "UTC", so don't repeat it.
      const where = timeZone === "UTC" ? "" : ` (${timeZone})`;
      return {
        content: [{ type: "text", text: `It is ${output.localTime}${where}.` }],
        structuredContent: output,
      };
    },
  );
}
