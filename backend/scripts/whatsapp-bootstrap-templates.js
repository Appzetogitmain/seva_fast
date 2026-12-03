import mongoose from "mongoose";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, "..", ".env") });

/**
 * One-time bootstrap for the Meta WhatsApp Cloud API migration.
 *
 * Meta must approve the exact body of every template before it can be sent,
 * so nothing goes out to customers until this has run and the templates show
 * APPROVED. Safe to re-run: a template Meta already has is skipped, not
 * duplicated.
 *
 *   node scripts/whatsapp-bootstrap-templates.js --dry-run   # print payloads
 *   node scripts/whatsapp-bootstrap-templates.js submit      # submit for approval
 *   node scripts/whatsapp-bootstrap-templates.js sync        # pull approval state
 *   node scripts/whatsapp-bootstrap-templates.js status      # show current state
 */
const MODE = (process.argv[2] || "status").replace(/^--/, "");

async function withDb(fn) {
  const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGO_URI or MONGODB_URI is not defined in the environment.");
  await mongoose.connect(mongoUri);
  console.log("Connected to MongoDB:", mongoose.connection.name);
  try {
    return await fn();
  } finally {
    await mongoose.disconnect();
  }
}

async function main() {
  const { TEMPLATE_MAP } = await import("../app/modules/whatsapp/whatsapp.templates.js");
  const { buildSubmissionComponents, submitAllTemplates, syncTemplatesFromMeta, fetchMetaTemplates } =
    await import("../app/modules/whatsapp/whatsapp.metaTemplates.js");

  if (MODE === "dry-run") {
    for (const [messageType, entry] of Object.entries(TEMPLATE_MAP)) {
      const components = await buildSubmissionComponents(messageType, entry.default);
      console.log(`\n── ${messageType} → "${entry.metaName}" [${entry.category}]`);
      console.log(JSON.stringify({ name: entry.metaName, language: "en", category: entry.category, components }, null, 2));
    }
    return;
  }

  if (MODE === "status") {
    const remote = await fetchMetaTemplates();
    const byName = new Map(remote.map((t) => [t.name, t]));
    console.log("\nMessage type            Meta template          Status");
    console.log("─".repeat(66));
    for (const [messageType, entry] of Object.entries(TEMPLATE_MAP)) {
      const match = byName.get(entry.metaName);
      const status = match ? match.status : "NOT_SUBMITTED";
      console.log(`${messageType.padEnd(23)} ${entry.metaName.padEnd(22)} ${status}`);
    }
    return;
  }

  if (MODE === "submit") {
    await withDb(async () => {
      const results = await submitAllTemplates({ language: "en" });
      for (const r of results) {
        console.log(r.error ? `FAIL  ${r.messageType}: ${r.error}` : `OK    ${r.messageType} → ${r.name} [${r.status}]`);
      }
      console.log("\nApproval is asynchronous. Re-run with `sync` once Meta has reviewed them.");
    });
    return;
  }

  if (MODE === "sync") {
    await withDb(async () => {
      const results = await syncTemplatesFromMeta();
      for (const r of results) {
        console.log(`${r.status.padEnd(14)} ${r.messageType} → ${r.name}${r.approved ? "  (live)" : ""}`);
      }
    });
    return;
  }

  console.error(`Unknown mode "${MODE}". Use: dry-run | submit | sync | status`);
  process.exitCode = 1;
}

main()
  .then(() => process.exit(process.exitCode || 0))
  .catch((error) => {
    console.error("Bootstrap failed:", error.message);
    process.exit(1);
  });
