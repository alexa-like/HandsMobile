package com.example.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.shape.RoundedCornerShape
import com.example.R

// Exact HandsMobile color tokens
object HandsColors {
    val Canvas = Color(0xFFF6F7F9)
    val Surface = Color(0xFFFFFFFF)
    val SurfaceSubtle = Color(0xFFF0F2F6)
    val SurfaceSoft = Color(0xFFF8FAFC)
    val BorderHairline = Color(0xFFE2E6EC)
    val BorderStrong = Color(0xFFCBD2DC)
    val DividerSubtle = Color(0xFFF1F5F9)

    val Ink = Color(0xFF0F172A)
    val InkSecondary = Color(0xFF475569)
    val InkBody = Color(0xFF334155)
    val InkMuted = Color(0xFF64748B)
    val InkPlaceholder = Color(0xFF94A3B8)

    val Accent = Color(0xFF1D4ED8)
    val AccentHover = Color(0xFF1E40AF)
    val AccentDark = Color(0xFF1E3A8A)
    val AccentSoft = Color(0xFFEFF6FF)
    val AccentTint = Color(0xFFF8FAFF)
    val AccentBorder = Color(0xFFDBEAFE)
    val AccentBorderStrong = Color(0xFFBFDBFE)
    val AccentBeacon = Color(0xFF3B82F6)

    val Success = Color(0xFF15803D)
    val SuccessDark = Color(0xFF166534)
    val SuccessSoft = Color(0xFFF0FDF4)
    val SuccessBorder = Color(0xFFBBF7D0)

    val Error = Color(0xFFB91C1C)
    val ErrorDark = Color(0xFF991B1B)
    val ErrorDeep = Color(0xFF7F1D1D)
    val ErrorSoft = Color(0xFFFEF2F2)
    val ErrorTint = Color(0xFFFEE2E2)
    val ErrorBorder = Color(0xFFFECACA)

    val Warning = Color(0xFFB45309)
    val WarningDark = Color(0xFF92400E)
    val WarningDeep = Color(0xFF78350F)
    val WarningSoft = Color(0xFFFFFBEB)
    val WarningBorder = Color(0xFFFDE68A)
    val WarningBorderStrong = Color(0xFFFCD34D)

    // Code Editor & Terminal dark palette
    val CodeBg = Color(0xFF0F172A)
    val CodeHeader = Color(0xFF1E293B)
    val CodeInputBar = Color(0xFF0B1120)
    val CodeBorder = Color(0xFF334155)
    val CodeText = Color(0xFFE2E8F0)
    val CodeSubtle = Color(0xFFCBD5E1)
    val CodeMuted = Color(0xFF94A3B8)
    val CodePrompt = Color(0xFF93C5FD)
    val CodeError = Color(0xFFFCA5A5)
    val CodeWarn = Color(0xFFFBBF24)
    val CodeSuccess = Color(0xFF4ADE80)
}

private val HandsLightColorScheme = lightColorScheme(
    primary = HandsColors.Accent,
    onPrimary = Color.White,
    primaryContainer = HandsColors.AccentSoft,
    onPrimaryContainer = HandsColors.AccentDark,
    secondary = HandsColors.InkSecondary,
    onSecondary = Color.White,
    secondaryContainer = HandsColors.SurfaceSubtle,
    onSecondaryContainer = HandsColors.Ink,
    tertiary = HandsColors.Success,
    onTertiary = Color.White,
    tertiaryContainer = HandsColors.SuccessSoft,
    onTertiaryContainer = HandsColors.SuccessDark,
    background = HandsColors.Canvas,
    onBackground = HandsColors.Ink,
    surface = HandsColors.Surface,
    onSurface = HandsColors.Ink,
    surfaceVariant = HandsColors.SurfaceSubtle,
    onSurfaceVariant = HandsColors.InkSecondary,
    outline = HandsColors.BorderStrong,
    outlineVariant = HandsColors.BorderHairline,
    error = HandsColors.Error,
    onError = Color.White,
    errorContainer = HandsColors.ErrorSoft,
    onErrorContainer = HandsColors.ErrorDark,
)

val DisplayFontFamily = FontFamily(
    Font(R.font.plus_jakarta_sans, FontWeight.Medium),
    Font(R.font.plus_jakarta_sans, FontWeight.SemiBold),
    Font(R.font.plus_jakarta_sans, FontWeight.Bold),
)

val BodyFontFamily = FontFamily(
    Font(R.font.dm_sans, FontWeight.Normal),
    Font(R.font.dm_sans, FontWeight.Medium),
    Font(R.font.dm_sans, FontWeight.SemiBold),
)

val MonoFontFamily = FontFamily(
    Font(R.font.jetbrains_mono, FontWeight.Normal),
    Font(R.font.jetbrains_mono, FontWeight.Medium),
)

val HandsTypography = Typography(
    headlineSmall = TextStyle(
        fontFamily = DisplayFontFamily,
        fontWeight = FontWeight.Bold,
        fontSize = 20.sp,
        lineHeight = 26.sp,
        letterSpacing = (-0.3).sp,
    ),
    titleLarge = TextStyle(
        fontFamily = DisplayFontFamily,
        fontWeight = FontWeight.Bold,
        fontSize = 18.sp,
        lineHeight = 24.sp,
        letterSpacing = (-0.2).sp,
    ),
    titleMedium = TextStyle(
        fontFamily = DisplayFontFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 15.sp,
        lineHeight = 20.sp,
    ),
    titleSmall = TextStyle(
        fontFamily = DisplayFontFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 13.sp,
        lineHeight = 18.sp,
    ),
    bodyLarge = TextStyle(
        fontFamily = BodyFontFamily,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 21.sp,
    ),
    bodyMedium = TextStyle(
        fontFamily = BodyFontFamily,
        fontWeight = FontWeight.Normal,
        fontSize = 13.sp,
        lineHeight = 19.sp,
    ),
    bodySmall = TextStyle(
        fontFamily = BodyFontFamily,
        fontWeight = FontWeight.Normal,
        fontSize = 12.sp,
        lineHeight = 16.sp,
    ),
    labelLarge = TextStyle(
        fontFamily = BodyFontFamily,
        fontWeight = FontWeight.Medium,
        fontSize = 13.sp,
        lineHeight = 18.sp,
    ),
    labelMedium = TextStyle(
        fontFamily = BodyFontFamily,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 14.sp,
    ),
    labelSmall = TextStyle(
        fontFamily = BodyFontFamily,
        fontWeight = FontWeight.Medium,
        fontSize = 10.sp,
        lineHeight = 12.sp,
    ),
)

val HandsShapes = Shapes(
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(10.dp),
    large = RoundedCornerShape(12.dp),
    extraLarge = RoundedCornerShape(16.dp),
)

@Composable
fun HandsMobileTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = HandsLightColorScheme,
        typography = HandsTypography,
        shapes = HandsShapes,
        content = content,
    )
}
