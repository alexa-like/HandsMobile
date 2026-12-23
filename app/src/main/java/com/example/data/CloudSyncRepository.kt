package com.example.data

import android.content.Context
import com.example.R
import com.example.firebase.OperationType
import com.example.firebase.handleFirestoreError
import com.google.firebase.Firebase
import com.google.firebase.auth.auth
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.snapshots
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.tasks.await

data class CloudPushResult(
    val uploadedFiles: Int,
    val deletedFiles: Int,
    val skippedFiles: Int,
    val uploadBytes: Int,
    val syncedMessages: Int,
    val nextManifest: Map<String, String>,
)

data class CloudPullResult(
    val project: CloudProject,
    val files: List<CloudProjectFile>,
    val messages: List<CloudChatMessage>,
    val manifest: Map<String, String>,
)

class CloudSyncRepository(private val db: FirebaseFirestore) {

    constructor(context: Context) : this(
        FirebaseFirestore.getInstance(
            context.applicationContext.getString(R.string.firestore_database_id),
        ),
    )

    private val auth get() = Firebase.auth

    private fun requireUserId(): String {
        val uid = auth.currentUser?.uid
        if (uid.isNullOrBlank()) {
            throw IllegalStateException("Please sign in with Google before using Cloud Sync.")
        }
        return uid
    }

    suspend fun ensureUserProfile(): Result<Unit> {
        val user = auth.currentUser ?: return Result.failure(IllegalStateException("Not signed in."))
        val uid = user.uid
        val path = "users/$uid"
        return try {
            val docRef = db.collection("users").document(uid)
            val snap = docRef.get().await()
            if (snap.exists()) {
                val updates = mutableMapOf<String, Any?>(
                    "displayName" to user.displayName?.take(120),
                    "email" to user.email?.take(200),
                    "photoURL" to user.photoUrl?.toString()?.take(500),
                    "updatedAt" to FieldValue.serverTimestamp(),
                ).filterValues { it != null }
                docRef.update(updates).await()
            } else {
                val payload = mutableMapOf<String, Any?>(
                    "uid" to uid,
                    "displayName" to user.displayName?.take(120),
                    "email" to user.email?.take(200),
                    "photoURL" to user.photoUrl?.toString()?.take(500),
                    "createdAt" to FieldValue.serverTimestamp(),
                    "updatedAt" to FieldValue.serverTimestamp(),
                ).filterValues { it != null }
                docRef.set(payload).await()
            }
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    fun observeCloudProjects(): Flow<List<CloudProject>> = flow {
        val uid = requireUserId()
        val path = "users/$uid/projects"
        emitAll(
            db.collection("users").document(uid).collection("projects")
                .snapshots()
                .map { snapshot ->
                    snapshot.toObjects(
                        CloudProject::class.java,
                        DocumentSnapshot.ServerTimestampBehavior.ESTIMATE,
                    ).sortedByDescending { it.updatedAt?.toDate()?.time ?: 0L }
                }
                .catch { error ->
                    val firestoreError = generateSequence(error) { it.cause }
                        .filterIsInstance<FirebaseFirestoreException>()
                        .firstOrNull()
                    if (firestoreError == null && error is CancellationException) throw error
                    val exceptionToLog = firestoreError ?: (error as? Exception)
                    if (exceptionToLog != null && auth.currentUser?.uid == uid) {
                        handleFirestoreError(exceptionToLog, OperationType.LIST, path)
                    }
                    throw error
                },
        )
    }

    suspend fun listCloudProjects(): Result<List<CloudProject>> {
        val uid = try {
            requireUserId()
        } catch (e: Exception) {
            return Result.failure(e)
        }
        val path = "users/$uid/projects"
        return try {
            val snap = db.collection("users").document(uid).collection("projects").get().await()
            val list = snap.toObjects(
                CloudProject::class.java,
                DocumentSnapshot.ServerTimestampBehavior.ESTIMATE,
            ).sortedByDescending { it.updatedAt?.toDate()?.time ?: 0L }
            Result.success(list)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.LIST, path)
            Result.failure(e)
        }
    }

    suspend fun pushProjectDelta(
        projectId: String,
        projectName: String,
        files: List<CloudSyncHelpers.SyncableFile>,
        messages: List<ChatMessage>,
        previousManifest: Map<String, String>,
    ): Result<CloudPushResult> {
        val uid = try {
            requireUserId()
        } catch (e: Exception) {
            return Result.failure(e)
        }
        val safeProjId = CloudSyncHelpers.sanitizeCloudId(projectId, "proj")
        val safeName = projectName.trim().ifEmpty { "Workspace" }.take(60)
        val projPath = "users/$uid/projects/$safeProjId"

        return try {
            ensureUserProfile().getOrThrow()

            val delta = CloudSyncHelpers.computeSyncDelta(files, previousManifest)
            val projRef = db.collection("users").document(uid).collection("projects").document(safeProjId)
            val existingProj = projRef.get().await()
            val fileCountLong = delta.nextManifest.size.coerceIn(0, 500).toLong()

            if (existingProj.exists()) {
                projRef.update(
                    mapOf(
                        "name" to safeName,
                        "fileCount" to fileCountLong,
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                ).await()
            } else {
                // Omit "id" because CloudProject uses @DocumentId
                projRef.set(
                    mapOf(
                        "ownerId" to uid,
                        "name" to safeName,
                        "fileCount" to fileCountLong,
                        "createdAt" to FieldValue.serverTimestamp(),
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                ).await()
            }

            // Delta upload changed files
            for (item in delta.toUpload) {
                val fileRef = projRef.collection("files").document(item.docId)
                val exists = fileRef.get().await().exists()
                if (exists) {
                    fileRef.update(
                        mapOf(
                            "path" to item.path,
                            "content" to item.content,
                            "hash" to item.hash,
                            "size" to item.size.toLong(),
                            "updatedAt" to FieldValue.serverTimestamp(),
                        ),
                    ).await()
                } else {
                    fileRef.set(
                        mapOf(
                            "ownerId" to uid,
                            "projectId" to safeProjId,
                            "path" to item.path,
                            "content" to item.content,
                            "hash" to item.hash,
                            "size" to item.size.toLong(),
                            "updatedAt" to FieldValue.serverTimestamp(),
                        ),
                    ).await()
                }
            }

            // Delete removed files
            for (item in delta.toDelete) {
                projRef.collection("files").document(item.docId).delete().await()
            }

            // Sync compact conversation history (up to last 60 messages)
            val trimmedMessages = messages.takeLast(CloudSyncHelpers.MAX_SYNC_MESSAGES_PER_PROJECT)
            var syncedMessages = 0
            trimmedMessages.forEachIndexed { idx, msg ->
                val docId = "m-${idx.toString().padStart(4, '0')}"
                val role = if (msg.role == "user") "user" else "assistant"
                val content = msg.content.take(CloudSyncHelpers.MAX_SYNC_MESSAGE_CHARS)
                val label = msg.timestamp.take(40)
                val msgRef = projRef.collection("messages").document(docId)
                val existingMsg = msgRef.get().await()
                if (existingMsg.exists()) {
                    msgRef.update(
                        mapOf(
                            "content" to content,
                            "timestampLabel" to label,
                            "order" to idx.toLong(),
                        ),
                    ).await()
                } else {
                    msgRef.set(
                        mapOf(
                            "ownerId" to uid,
                            "projectId" to safeProjId,
                            "role" to role,
                            "content" to content,
                            "timestampLabel" to label,
                            "order" to idx.toLong(),
                            "createdAt" to FieldValue.serverTimestamp(),
                        ),
                    ).await()
                }
                syncedMessages += 1
            }

            Result.success(
                CloudPushResult(
                    uploadedFiles = delta.toUpload.size,
                    deletedFiles = delta.toDelete.size,
                    skippedFiles = delta.skippedCount,
                    uploadBytes = delta.uploadBytes,
                    syncedMessages = syncedMessages,
                    nextManifest = delta.nextManifest,
                ),
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, projPath)
            Result.failure(e)
        }
    }

    suspend fun pullProject(projectId: String): Result<CloudPullResult> {
        val uid = try {
            requireUserId()
        } catch (e: Exception) {
            return Result.failure(e)
        }
        val safeProjId = CloudSyncHelpers.sanitizeCloudId(projectId, "proj")
        val projPath = "users/$uid/projects/$safeProjId"

        return try {
            val projRef = db.collection("users").document(uid).collection("projects").document(safeProjId)
            val projSnap = projRef.get().await()
            val project = projSnap.toObject(
                CloudProject::class.java,
                DocumentSnapshot.ServerTimestampBehavior.ESTIMATE,
            ) ?: return Result.failure(IllegalStateException("Cloud project not found."))

            val filesSnap = projRef.collection("files").get().await()
            val files = filesSnap.toObjects(
                CloudProjectFile::class.java,
                DocumentSnapshot.ServerTimestampBehavior.ESTIMATE,
            )

            val msgsSnap = projRef.collection("messages").get().await()
            val messages = msgsSnap.toObjects(
                CloudChatMessage::class.java,
                DocumentSnapshot.ServerTimestampBehavior.ESTIMATE,
            ).sortedBy { it.order }

            val manifest = files.associate { it.path to it.hash }
            Result.success(CloudPullResult(project, files, messages, manifest))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.GET, projPath)
            Result.failure(e)
        }
    }

    suspend fun deleteCloudProject(projectId: String): Result<Unit> {
        val uid = try {
            requireUserId()
        } catch (e: Exception) {
            return Result.failure(e)
        }
        val safeProjId = CloudSyncHelpers.sanitizeCloudId(projectId, "proj")
        val projPath = "users/$uid/projects/$safeProjId"

        return try {
            val projRef = db.collection("users").document(uid).collection("projects").document(safeProjId)
            val filesSnap = projRef.collection("files").get().await()
            for (doc in filesSnap.documents) {
                doc.reference.delete().await()
            }
            val msgsSnap = projRef.collection("messages").get().await()
            for (doc in msgsSnap.documents) {
                doc.reference.delete().await()
            }
            projRef.delete().await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.DELETE, projPath)
            Result.failure(e)
        }
    }
}
