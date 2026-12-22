# HandsMobile Cloud Sync Security Spec

## 1. Data Invariants
1. **Strict Owner Isolation (PII & Private Code)**: Every document under `/users/{userId}`—including user profiles (`email`, `displayName`, `photoURL`), projects, source files, and chat messages—may only be read, listed, created, updated, or deleted by the authenticated owner whose `request.auth.uid == userId`.
2. **Email Verification Gate**: All writes require `request.auth.token.email_verified == true`.
3. **Immutable Ownership & Timestamps**: `uid`, `ownerId`, `projectId`, `id`, and `createdAt` cannot change after creation. Server time (`request.time`) is strictly required on `createdAt` (create) and `updatedAt` (create/update).
4. **Master Gate Parent Existence**: Creating or updating a project file or message requires the parent `/users/{userId}/projects/{projectId}` document to exist and belong to `request.auth.uid`.
5. **Strict Schema & Bounds**: No unknown shadow fields (`hasAll` + `hasOnly` on create, `diff().affectedKeys().hasOnly(...)` on update). Every string and numeric field is strictly type- and size-bounded to prevent denial-of-wallet resource exhaustion (e.g., max 200 KB per file, max 60 chars per project name, max 128 chars per ID matching `^[a-zA-Z0-9_\-]+$`).

## 2. "Dirty Dozen" Malicious Payloads (All Must Return `PERMISSION_DENIED`)
1. Unauthenticated read of `/users/alice/projects/proj-1`.
2. Authenticated `bob` reading `alice`'s profile `/users/alice` (PII leak test).
3. Authenticated `bob` listing `/users/alice/projects`.
4. Unverified-email `alice` (`email_verified: false`) creating `/users/alice/projects/proj-1`.
5. `alice` creating a project with spoofed `ownerId: "bob"`.
6. `alice` creating a project with an extra shadow field `{ ..., role: "admin" }`.
7. `alice` creating a project with a poisoned 500-char ID.
8. `alice` updating a project to change immutable `ownerId` or `createdAt`.
9. `alice` creating a project file with `updatedAt` set to a forged client timestamp (not `request.time`).
10. `alice` creating a project file under a nonexistent parent project (orphan write).
11. `alice` creating a project file with a 500,000-character `content` payload (> 200 KB cap).
12. `alice` updating a chat message with an invalid `role: "system"` or mutating `ownerId`.

## 3. Verification
See `firestore.rules.test.ts` for automated assertion coverage against these invariants (plus live rule linting via ESLint `@firebase/eslint-plugin-security-rules`).
