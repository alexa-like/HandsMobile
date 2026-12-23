import { createRequire } from "node:module";
import { test, before, after, beforeEach } from "node:test";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

beforeEach(async () => {
  if (testEnv) await testEnv.clearFirestore();
});

test("Unauthenticated user cannot read or write projects", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("projects").doc("proj-1").get()
  );
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("projects").get()
  );
});

test("Cross-user isolation blocks bob from reading alice profile and projects", async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.collection("users").doc(ALICE_UID).set({
      uid: ALICE_UID,
      displayName: "Alice",
      email: "alice@example.com",
      createdAt: new Date(Date.now() - 10000),
      updatedAt: new Date(Date.now() - 10000),
    });
    await db.collection("users").doc(ALICE_UID).collection("projects").doc("proj-1").set({
      ownerId: ALICE_UID,
      name: "Todo App",
      fileCount: 1,
      createdAt: new Date(Date.now() - 10000),
      updatedAt: new Date(Date.now() - 10000),
    });
  });

  const bobDb = testEnv.authenticatedContext(BOB_UID, { email_verified: true }).firestore();
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("projects").get());
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("projects").doc("proj-1").get()
  );
});

test("Unverified owner cannot create project", async () => {
  const aliceUnverified = testEnv
    .authenticatedContext(ALICE_UID, { email_verified: false })
    .firestore();
  const now = new Date(Date.now() - 1000);
  await assertFails(
    aliceUnverified.collection("users").doc(ALICE_UID).collection("projects").doc("proj-1").set({
      ownerId: ALICE_UID,
      name: "My App",
      fileCount: 0,
      createdAt: now,
      updatedAt: now,
    })
  );
});

test("Verified owner can create, list, update project, files, and messages matching Kotlin models", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID, { email_verified: true }).firestore();
  const created = new Date(Date.now() - 5000);
  const updated = new Date(Date.now() - 1000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      uid: ALICE_UID,
      displayName: "Alice Dev",
      email: "alice@example.com",
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("projects").get()
  );

  const projRef = aliceDb.collection("users").doc(ALICE_UID).collection("projects").doc("proj-1");
  await assertSucceeds(
    projRef.set({
      ownerId: ALICE_UID,
      name: "Task Tracker",
      fileCount: 1,
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("projects").doc("proj-2").set({
      id: "proj-2",
      ownerId: ALICE_UID,
      name: "Bad",
      fileCount: 0,
      createdAt: created,
      updatedAt: created,
    })
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("projects").doc("proj-3").set({
      ownerId: ALICE_UID,
      name: "Future",
      fileCount: 0,
      createdAt: new Date(Date.now() + 60000),
      updatedAt: new Date(Date.now() + 60000),
    })
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("projects").doc("proj-4").set({
      ownerId: ALICE_UID,
      name: "Shadow",
      fileCount: 0,
      role: "admin",
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(
    projRef.update({
      name: "Task Tracker v2",
      fileCount: 2,
      updatedAt: updated,
    })
  );
  await assertFails(
    projRef.update({
      ownerId: BOB_UID,
      updatedAt: updated,
    })
  );

  await assertSucceeds(
    projRef.collection("files").doc("f-1234abcd").set({
      ownerId: ALICE_UID,
      projectId: "proj-1",
      path: "index.html",
      content: "<h1>Hello</h1>",
      hash: "1234abcd",
      size: 14,
      updatedAt: updated,
    })
  );
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("projects")
      .doc("missing-proj")
      .collection("files")
      .doc("f-1")
      .set({
        ownerId: ALICE_UID,
        projectId: "missing-proj",
        path: "index.html",
        content: "<h1>Orphan</h1>",
        hash: "1234",
        size: 15,
        updatedAt: updated,
      })
  );

  await assertSucceeds(
    projRef.collection("messages").doc("msg-1").set({
      ownerId: ALICE_UID,
      projectId: "proj-1",
      role: "user",
      content: "Build a task tracker",
      timestampLabel: "10:15 AM",
      order: 0,
      createdAt: updated,
    })
  );
  await assertFails(
    projRef.collection("messages").doc("msg-2").set({
      ownerId: ALICE_UID,
      projectId: "proj-1",
      role: "system",
      content: "Hack",
      timestampLabel: "10:15 AM",
      order: 1,
      createdAt: updated,
    })
  );
});
