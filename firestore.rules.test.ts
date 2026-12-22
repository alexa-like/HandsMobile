import assert from 'node:assert/strict';
import fs from 'fs';
import test from 'node:test';

const rules = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf-8');

test('firestore.rules enforces default deny, rules_version 2, email verification, and owner isolation', () => {
  assert.ok(rules.includes("rules_version = '2';"));
  assert.ok(rules.includes('match /{document=**} {\n      allow read, write: if false;'));
  assert.ok(rules.includes('request.auth.token.email_verified == true'));
  assert.ok(rules.includes('allow get: if isOwner(userId) && isValidId(userId);'));
  assert.ok(rules.includes('allow list: if false;'));
});

test('firestore.rules enforces Dirty Dozen invariants across projects, files, and messages', () => {
  // No blanket signed-in reads or client-delegated lists
  assert.ok(!/allow\s+(?:read|list|get)\s*:\s*if\s+isSignedIn\(\)\s*;/.test(rules));
  assert.ok(rules.includes('resource.data.ownerId == request.auth.uid'));

  // Validation blueprints wrap every create and update
  assert.ok(rules.includes('isValidUserProfile(incoming(), userId)'));
  assert.ok(rules.includes('isValidCloudProject(incoming(), userId, projectId)'));
  assert.ok(rules.includes('isValidCloudProjectFile(incoming(), userId, projectId)'));
  assert.ok(rules.includes('isValidCloudChatMessage(incoming(), userId, projectId)'));

  // Strict keys, immutable ownership, server timestamps, and parent existence check
  assert.ok(rules.includes('affectedKeys().hasOnly('));
  assert.ok(rules.includes('incoming().ownerId == existing().ownerId'));
  assert.ok(rules.includes('incoming().createdAt == request.time'));
  assert.ok(rules.includes('incoming().updatedAt == request.time'));
  assert.ok(rules.includes('projectBelongsToOwner(userId, projectId)'));

  // Bounded content sizes against denial-of-wallet payloads
  assert.ok(rules.includes('data.content.size() <= 200000'));
  assert.ok(rules.includes('data.content.size() <= 16000'));
  assert.ok(rules.includes('data.name.size() <= 60'));
});
