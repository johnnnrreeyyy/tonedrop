import { Image, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

const TIKTOK_HOST_RE =
  /(?:^|\.)(?:tiktokcdn(?:-us|-eu|-sg|-in)?\.com|tiktokcdn\.net|tiktokv\.com|byteoversea\.com|ibytedtos\.com|byteimg\.com|tikwm\.com)$/i;

function resolveThumbSource(uri, fallback) {
  if (typeof uri === 'string' && /^(?:https?:|file:|content:|ph:|assets-library:)/i.test(uri)) {
    let isTikTok = false;
    try {
      isTikTok = Platform.OS !== 'web' && /^https?:/i.test(uri) && TIKTOK_HOST_RE.test(new URL(uri).hostname);
    } catch {}
    return isTikTok ? { uri, headers: { Referer: 'https://www.tiktok.com/' } } : { uri };
  }
  return fallback || null;
}

const TONE = {
  success: {
    icon: '✓',
    circleBg: 'rgba(48, 209, 88, 0.18)',
    circleBorder: '#30D158',
    iconColor: '#30D158',
    badgeBg: 'rgba(48, 209, 88, 0.12)',
    badgeBorder: 'rgba(48, 209, 88, 0.35)',
    badgeText: '#30D158',
    cardBorder: 'rgba(48, 209, 88, 0.35)',
  },
  warning: {
    icon: '!',
    circleBg: 'rgba(238, 162, 26, 0.18)',
    circleBorder: '#EEA21A',
    iconColor: '#EEA21A',
    badgeBg: 'rgba(238, 162, 26, 0.14)',
    badgeBorder: 'rgba(238, 162, 26, 0.4)',
    badgeText: '#EEA21A',
    cardBorder: 'rgba(238, 162, 26, 0.38)',
  },
  danger: {
    icon: '!',
    circleBg: 'rgba(255, 69, 58, 0.18)',
    circleBorder: '#FF453A',
    iconColor: '#FF6961',
    badgeBg: 'rgba(255, 69, 58, 0.14)',
    badgeBorder: 'rgba(255, 69, 58, 0.42)',
    badgeText: '#FF6961',
    cardBorder: 'rgba(255, 69, 58, 0.38)',
  },
  info: {
    icon: '✦',
    circleBg: 'rgba(238, 162, 26, 0.16)',
    circleBorder: '#EEA21A',
    iconColor: '#EEA21A',
    badgeBg: 'rgba(238, 162, 26, 0.12)',
    badgeBorder: 'rgba(238, 162, 26, 0.34)',
    badgeText: '#EEA21A',
    cardBorder: 'rgba(238, 162, 26, 0.34)',
  },
};

export function BentoToast({ toast, onDismiss }) {
  if (!toast) return null;
  return (
    <View style={styles.toastWrap} pointerEvents="box-none">
      <View style={styles.toastCard}>
        <View style={styles.toastDot} />
        <View style={styles.toastMeta}>
          <Text style={styles.toastTitle} numberOfLines={1}>
            {toast.title}
          </Text>
          {!!toast.subtitle && (
            <Text style={styles.toastSub} numberOfLines={2}>
              {toast.subtitle}
            </Text>
          )}
        </View>
        {toast.actionLabel && toast.onAction ? (
          <Pressable
            accessibilityRole="button"
            style={styles.toastActionBtn}
            onPress={() => {
              const fn = toast.onAction;
              onDismiss?.();
              fn();
            }}
          >
            <Text style={styles.toastActionText}>{toast.actionLabel}</Text>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" onPress={onDismiss} hitSlop={8}>
          <Text style={styles.toastClose}>✕</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default function BentoDialogModal({ dialog, onClose, inline = false }) {
  if (!dialog) return null;
  const palette = TONE[dialog.tone] || TONE.warning;
  const buttons = Array.isArray(dialog.buttons) && dialog.buttons.length > 0
    ? dialog.buttons
    : [{ label: 'OK', variant: 'primary', onPress: onClose }];
  const thumbSource = dialog.media
    ? resolveThumbSource(dialog.media.thumbnail, dialog.media.fallbackIcon)
    : null;

  const content = (
    <View style={[styles.overlay, inline && styles.inlineOverlay]}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      <View style={[styles.card, { borderColor: palette.cardBorder }]}>
        <View style={styles.topRow}>
          <View
            style={[
              styles.iconCircle,
              { backgroundColor: palette.circleBg, borderColor: palette.circleBorder },
            ]}
          >
            <Text style={[styles.iconText, { color: palette.iconColor }]}>
              {dialog.icon || palette.icon}
            </Text>
          </View>
          {!!dialog.badge && (
            <View
              style={[
                styles.badgePill,
                { backgroundColor: palette.badgeBg, borderColor: palette.badgeBorder },
              ]}
            >
              <Text style={[styles.badgeText, { color: palette.badgeText }]}>
                {dialog.badge}
              </Text>
            </View>
          )}
        </View>

        {!!dialog.title && <Text style={styles.title}>{dialog.title}</Text>}
        {!!dialog.message && <Text style={styles.message}>{dialog.message}</Text>}

        {dialog.media && (
          <View style={styles.mediaBox}>
            {thumbSource ? (
              <Image source={thumbSource} style={styles.mediaThumb} resizeMode="cover" />
            ) : (
              <View style={styles.mediaThumb} />
            )}
            <View style={styles.mediaMeta}>
              <Text style={styles.mediaTitle} numberOfLines={2}>
                {dialog.media.title || 'Media File'}
              </Text>
              {!!dialog.media.tag && (
                <View style={styles.mediaTag}>
                  <Text style={styles.mediaTagText}>{dialog.media.tag}</Text>
                </View>
              )}
            </View>
          </View>
        )}

        {dialog.note && (
          <View style={styles.noteBox}>
            {!!dialog.note.title && <Text style={styles.noteTitle}>{dialog.note.title}</Text>}
            {!!dialog.note.text && <Text style={styles.noteText}>{dialog.note.text}</Text>}
          </View>
        )}

        <View style={styles.buttonStack}>
          {buttons.map((btn, idx) => {
            const isDanger = btn.variant === 'danger';
            const isSecondary = btn.variant === 'secondary';
            return (
              <Pressable
                key={`${btn.label}-${idx}`}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.btn,
                  isDanger
                    ? styles.btnDanger
                    : isSecondary
                    ? styles.btnSecondary
                    : styles.btnPrimary,
                  pressed && styles.btnPressed,
                ]}
                onPress={() => {
                  const action = btn.onPress;
                  onClose?.();
                  action?.();
                }}
              >
                <Text
                  style={[
                    styles.btnText,
                    isDanger
                      ? styles.btnDangerText
                      : isSecondary
                      ? styles.btnSecondaryText
                      : styles.btnPrimaryText,
                  ]}
                >
                  {btn.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );

  if (inline) return content;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      {content}
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.82)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  inlineOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 999,
    elevation: 24,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#17171B',
    borderWidth: 1,
    borderRadius: 26,
    padding: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.65,
    shadowRadius: 24,
    elevation: 16,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 12,
  },
  iconCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1.5,
    justifyContent: 'center',
    alignItems: 'center',
  },
  iconText: {
    fontSize: 14,
    fontWeight: '900',
  },
  badgePill: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  title: {
    color: '#F5F5F7',
    fontSize: 17,
    fontWeight: '800',
    marginBottom: 6,
  },
  message: {
    color: '#A4A4AA',
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 14,
  },
  mediaBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#212126',
    borderColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth: 1,
    borderRadius: 18,
    padding: 12,
    marginBottom: 12,
  },
  mediaThumb: {
    width: 50,
    height: 50,
    borderRadius: 12,
    backgroundColor: '#121214',
    borderWidth: 1,
    borderColor: 'rgba(238, 162, 26, 0.25)',
  },
  mediaMeta: {
    flex: 1,
    minWidth: 0,
    gap: 6,
  },
  mediaTitle: {
    color: '#F5F5F7',
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 18,
  },
  mediaTag: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(238, 162, 26, 0.14)',
    borderColor: 'rgba(238, 162, 26, 0.3)',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  mediaTagText: {
    color: '#EEA21A',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  noteBox: {
    backgroundColor: 'rgba(0, 0, 0, 0.3)',
    borderColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    marginBottom: 16,
    gap: 4,
  },
  noteTitle: {
    color: '#F5F5F7',
    fontSize: 12,
    fontWeight: '700',
  },
  noteText: {
    color: '#A4A4AA',
    fontSize: 11,
    lineHeight: 16,
  },
  buttonStack: {
    gap: 8,
  },
  btn: {
    width: '100%',
    borderRadius: 16,
    paddingVertical: 13,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPrimary: {
    backgroundColor: '#EEA21A',
  },
  btnDanger: {
    backgroundColor: '#FF453A',
  },
  btnSecondary: {
    backgroundColor: '#212126',
    borderColor: 'rgba(255, 255, 255, 0.12)',
    borderWidth: 1,
  },
  btnPressed: {
    opacity: 0.86,
    transform: [{ scale: 0.99 }],
  },
  btnText: {
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  btnPrimaryText: {
    color: '#121214',
  },
  btnDangerText: {
    color: '#FFFFFF',
  },
  btnSecondaryText: {
    color: '#D1D1D6',
    fontWeight: '700',
    fontSize: 13,
  },
  toastWrap: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 24,
    zIndex: 900,
    elevation: 18,
    alignItems: 'center',
  },
  toastCard: {
    width: '100%',
    maxWidth: 420,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#1B1B20',
    borderColor: 'rgba(238, 162, 26, 0.45)',
    borderWidth: 1,
    borderRadius: 18,
    paddingVertical: 11,
    paddingHorizontal: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.5,
    shadowRadius: 16,
    elevation: 12,
  },
  toastDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#EEA21A',
  },
  toastMeta: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  toastTitle: {
    color: '#F5F5F7',
    fontSize: 12,
    fontWeight: '800',
  },
  toastSub: {
    color: '#A4A4AA',
    fontSize: 11,
  },
  toastActionBtn: {
    backgroundColor: 'rgba(238, 162, 26, 0.18)',
    borderColor: 'rgba(238, 162, 26, 0.45)',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  toastActionText: {
    color: '#EEA21A',
    fontSize: 11,
    fontWeight: '800',
  },
  toastClose: {
    color: '#8E8E93',
    fontSize: 14,
    fontWeight: '700',
    paddingLeft: 4,
  },
});
