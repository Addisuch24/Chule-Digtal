# Preserve generic type metadata & annotations required by Retrofit and Gson
-keepattributes Signature,InnerClasses,EnclosingMethod
-keepattributes *Annotation*

# Preserve Gson internals and stream classes
-keep class sun.misc.Unsafe { *; }
-keep class com.google.gson.stream.** { *; }

# Preserve all Retrofit/Gson request/response DTOs and domain models (many fields rely on Kotlin property names without @SerializedName)
-keep class com.chuledigita.mobile.data.remote.model.** { *; }
-keepclassmembers class com.chuledigita.mobile.data.remote.model.** { *; }
-keep class com.chuledigita.mobile.domain.model.** { *; }
-keepclassmembers class com.chuledigita.mobile.domain.model.** { *; }
-keep class com.chuledigita.mobile.data.remote.RegisterDeviceRequest { *; }
-keep class com.chuledigita.mobile.data.remote.LogoutDeviceRequest { *; }
-keep class com.chuledigita.mobile.data.remote.DeviceRegistrationResponse { *; }
-keep class com.chuledigita.mobile.data.remote.HealthResponse { *; }

# Preserve Retrofit service interface methods and parameter signatures
-keep interface com.chuledigita.mobile.data.remote.ApiService { *; }

# Socket.IO & Engine.IO reflection/event classes
-keep class io.socket.** { *; }
-keepclassmembers class io.socket.** { *; }
