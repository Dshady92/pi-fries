package com.fries.pidesk.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.sp
import com.fries.pidesk.data.AppPrefs
import com.fries.pidesk.data.ToolCategory
import com.fries.pidesk.data.isColorLight

data class FriesColors(
    val isDark: Boolean,
    val bg: Color,
    val surface: Color,
    val surface2: Color,
    val userBg: Color,
    val hover: Color,
    val line: Color,
    val lineStrong: Color,
    val fg: Color,
    val fg2: Color,
    val fg3: Color,
    val accent: Color,
    val onAccent: Color,
    val ok: Color,
    val warn: Color,
    val err: Color,
)

data class ThemePreset(
    val id: String,
    val label: String,
    val colors: FriesColors,
)

val SpaceGrayDark = FriesColors(
    isDark = true,
    bg = Color(0xFF111113),
    surface = Color(0xFF1D1D20),
    surface2 = Color(0xFF28282C),
    userBg = Color(0xFF173455),
    hover = Color(0x14FFFFFF),
    line = Color(0xFF353539),
    lineStrong = Color(0xFF515157),
    fg = Color(0xFFF5F5F7),
    fg2 = Color(0xFFC7C7CD),
    fg3 = Color(0xFFA1A1AA),
    accent = Color(0xFF70BAFF),
    onAccent = Color(0xFF071931),
    ok = Color(0xFF4ADE80),
    warn = Color(0xFFFBBF24),
    err = Color(0xFFF87171),
)

val PorcelainLight = FriesColors(
    isDark = false,
    bg = Color(0xFFFFFFFF),
    surface = Color(0xFFF5F5F7),
    surface2 = Color(0xFFECECF0),
    userBg = Color(0xFFE1EFFF),
    hover = Color(0x0A000000),
    line = Color(0xFFE1E1E5),
    lineStrong = Color(0xFFC6C6CC),
    fg = Color(0xFF1D1D1F),
    fg2 = Color(0xFF424245),
    fg3 = Color(0xFF626268),
    accent = Color(0xFF0066CC),
    onAccent = Color(0xFFFFFFFF),
    ok = Color(0xFF16A34A),
    warn = Color(0xFFD97706),
    err = Color(0xFFDC2626),
)

val ThemePresets = listOf(
    ThemePreset("space-gray", "深空灰", SpaceGrayDark),
    ThemePreset(
        "obsidian",
        "曜石黑",
        SpaceGrayDark.copy(bg = Color(0xFF09090B), surface = Color(0xFF141418), surface2 = Color(0xFF1E1E24)),
    ),
    ThemePreset(
        "slate",
        "板岩蓝",
        SpaceGrayDark.copy(bg = Color(0xFF0F172A), surface = Color(0xFF1E293B), surface2 = Color(0xFF334155), userBg = Color(0xFF1D4ED8).copy(alpha = 0.28f), line = Color(0xFF334155)),
    ),
    ThemePreset(
        "pine",
        "松林暗",
        SpaceGrayDark.copy(bg = Color(0xFF0D1512), surface = Color(0xFF16231E), surface2 = Color(0xFF20322B), accent = Color(0xFF6EE7B7), onAccent = Color(0xFF06291E)),
    ),
    ThemePreset(
        "ember",
        "余烬暖",
        SpaceGrayDark.copy(bg = Color(0xFF171211), surface = Color(0xFF231B19), surface2 = Color(0xFF322623), accent = Color(0xFFFDBA74), onAccent = Color(0xFF2D1605)),
    ),
    ThemePreset("porcelain", "瓷白", PorcelainLight),
    ThemePreset(
        "sand",
        "暖沙纸",
        PorcelainLight.copy(bg = Color(0xFFFAF6F0), surface = Color(0xFFF3ECE1), surface2 = Color(0xFFE9DFCF), userBg = Color(0xFFE7EFFA), line = Color(0xFFDDD2C2)),
    ),
    ThemePreset(
        "mist",
        "青雾浅",
        PorcelainLight.copy(bg = Color(0xFFF6F9FC), surface = Color(0xFFECF2F8), surface2 = Color(0xFFE1EAF3), accent = Color(0xFF0284C7)),
    ),
)

val AccentSwatches = listOf(
    "" to "默认",
    "#70BAFF" to "天蓝",
    "#818CF8" to "靛蓝",
    "#34D399" to "翡翠",
    "#FBBF24" to "琥珀",
    "#F472B6" to "玫红",
    "#C084FC" to "紫罗兰",
)

val LocalFriesColors = staticCompositionLocalOf { SpaceGrayDark }
val LocalFriesPrefs = staticCompositionLocalOf { AppPrefs() }

fun toolCategoryColor(cat: ToolCategory, isDark: Boolean): Color = when (cat) {
    ToolCategory.EXEC -> if (isDark) Color(0xFFFCD34D) else Color(0xFFB45309)
    ToolCategory.READ -> if (isDark) Color(0xFF7DD3FC) else Color(0xFF0369A1)
    ToolCategory.EDIT -> if (isDark) Color(0xFFC4B5FD) else Color(0xFF6D28D9)
    ToolCategory.SEARCH -> if (isDark) Color(0xFF5EEAD4) else Color(0xFF0F766E)
    ToolCategory.WEB -> if (isDark) Color(0xFF93C5FD) else Color(0xFF1D4ED8)
    ToolCategory.TODO -> if (isDark) Color(0xFF6EE7B7) else Color(0xFF047857)
    ToolCategory.AGENT -> if (isDark) Color(0xFFF0ABFC) else Color(0xFFA21CAF)
    ToolCategory.OTHER -> if (isDark) Color(0xFFA1A1AA) else Color(0xFF52525B)
}

fun backendBadgeColor(backendId: String?, isDark: Boolean): Color {
    val id = (backendId ?: "pi").lowercase()
    return when {
        id.contains("agy") -> if (isDark) Color(0xFF818CF8) else Color(0xFF4338CA)
        id.contains("opencode") || id.contains("oc") -> if (isDark) Color(0xFF34D399) else Color(0xFF047857)
        id.contains("gemini") || id.contains("gm") -> if (isDark) Color(0xFF38BDF8) else Color(0xFF0369A1)
        id.contains("codex") || id.contains("cdx") -> if (isDark) Color(0xFFFBBF24) else Color(0xFFB45309)
        else -> if (isDark) Color(0xFFC7C7CD) else Color(0xFF52525B)
    }
}

@Composable
fun FriesTheme(
    prefs: AppPrefs,
    content: @Composable () -> Unit,
) {
    val sysDark = isSystemInDarkTheme()
    val base = when (prefs.themeId) {
        "system" -> if (sysDark) SpaceGrayDark else PorcelainLight
        else -> ThemePresets.firstOrNull { it.id == prefs.themeId }?.colors
            ?: if (sysDark) SpaceGrayDark else PorcelainLight
    }

    val resolved = if (prefs.accentHex.startsWith("#") && prefs.accentHex.length == 7) {
        val parsed = runCatching {
            val rgb = prefs.accentHex.substring(1).toLong(16)
            0xFF000000L or rgb
        }.getOrNull()
        if (parsed != null) {
            base.copy(
                accent = Color(parsed),
                onAccent = if (isColorLight(parsed)) Color(0xFF09090B) else Color(0xFFFFFFFF),
            )
        } else base
    } else base

    val m3Scheme = if (resolved.isDark) {
        darkColorScheme(
            primary = resolved.accent,
            onPrimary = resolved.onAccent,
            background = resolved.bg,
            onBackground = resolved.fg,
            surface = resolved.surface,
            onSurface = resolved.fg,
            surfaceVariant = resolved.surface2,
            onSurfaceVariant = resolved.fg2,
            outline = resolved.line,
            error = resolved.err,
        )
    } else {
        lightColorScheme(
            primary = resolved.accent,
            onPrimary = resolved.onAccent,
            background = resolved.bg,
            onBackground = resolved.fg,
            surface = resolved.surface,
            onSurface = resolved.fg,
            surfaceVariant = resolved.surface2,
            onSurfaceVariant = resolved.fg2,
            outline = resolved.line,
            error = resolved.err,
        )
    }

    val typography = Typography(
        bodyLarge = TextStyle(fontSize = prefs.bodyFontSize.sp, lineHeight = (prefs.bodyFontSize * 1.6f).sp),
        bodyMedium = TextStyle(fontSize = (prefs.bodyFontSize - 0.5f).sp, lineHeight = (prefs.bodyFontSize * 1.55f).sp),
        labelSmall = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 11.sp),
    )

    CompositionLocalProvider(
        LocalFriesColors provides resolved,
        LocalFriesPrefs provides prefs,
    ) {
        MaterialTheme(
            colorScheme = m3Scheme,
            typography = typography,
            content = content,
        )
    }
}
