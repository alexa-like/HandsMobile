# Keep reflection / annotation metadata for Firestore, Auth, and Credential Manager
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

# Keep Firestore data models
-keep @androidx.annotation.Keep class * { *; }
-keep @com.google.firebase.firestore.IgnoreExtraProperties class * { *; }
-keepclassmembers class com.example.data.Cloud* { *; }

# Keep AndroidX Credentials & Google Sign-In reflection classes
-keep class androidx.credentials.** { *; }
-keep class com.google.android.libraries.identity.googleid.** { *; }
