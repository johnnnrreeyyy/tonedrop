import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getWebUrl } from './imageMedia';
import BentoDialogModal from './BentoDialogModal';

const TIKTOK_IMAGE_HOST_RE =
  /(?:^|\.)(?:tiktokcdn(?:-us|-eu|-sg|-in)?\.com|tiktokcdn\.net|tiktokv\.com|byteoversea\.com|ibytedtos\.com|byteimg\.com|tikwm\.com)$/i;
const FB_IMAGE_HOST_RE = /(?:^|\.)(?:fbcdn\.net|fbsbx\.com)$/i;
const IG_IMAGE_HOST_RE = /(?:^|\.)(?:cdninstagram\.com|instagram\.com)$/i;

function isTikTokCdnUri(uri) {
  try {
    return Boolean(uri && /^https?:\/\//i.test(uri) && TIKTOK_IMAGE_HOST_RE.test(new URL(uri).hostname));
  } catch {
    return false;
  }
}

function isFacebookCdnUri(uri) {
  try {
    return Boolean(uri && /^https?:\/\//i.test(uri) && FB_IMAGE_HOST_RE.test(new URL(uri).hostname));
  } catch {
    return false;
  }
}

function isInstagramCdnUri(uri) {
  try {
    return Boolean(uri && /^https?:\/\//i.test(uri) && IG_IMAGE_HOST_RE.test(new URL(uri).hostname));
  } catch {
    return false;
  }
}

export default function ImageViewerModal({
  imageItem,
  galleryItems = [],
  onSelectGalleryItem,
  onShare,
  onDelete,
  confirmDialog,
  onDismissConfirm,
  onClose,
  fullScreen = false,
}) {
  const [zoomed, setZoomed] = useState(false);
  const [loadingUri, setLoadingUri] = useState(null);
  const [failedUris, setFailedUris] = useState({});
  const [stageWidth, setStageWidth] = useState(340);
  const [stageHeight, setStageHeight] = useState(390);
  const [activeIndex, setActiveIndex] = useState(0);

  const flatListRef = useRef(null);
  const lastTapRef = useRef(0);

  const items = galleryItems.length > 0 ? galleryItems : imageItem ? [imageItem] : [];

  useEffect(() => {
    setZoomed(false);
    setFailedUris({});
    if (!imageItem) return;
    const idx = items.findIndex((g) => g.id === imageItem.id);
    const targetIdx = idx >= 0 ? idx : 0;
    setActiveIndex(targetIdx);
    const timer = setTimeout(() => {
      try {
        flatListRef.current?.scrollToIndex({ index: targetIdx, animated: false });
      } catch {}
    }, 40);
    return () => clearTimeout(timer);
  }, [imageItem?.id, stageWidth]);

  const currentItem = items[activeIndex] || imageItem;
  const SafeContainer = fullScreen ? SafeAreaView : View;
  const normalizeUri = (raw) => {
    if (typeof raw === 'string' && /^(?:file|content|ph|assets-library):\/\//i.test(raw)) return raw;
    return getWebUrl(raw);
  };
  const getImageUri = (item) => {
    const primary = normalizeUri(item?.viewUri || item?.localUri || item?.thumbnail || item?.remoteUrl);
    if (primary && !failedUris[primary]) return primary;
    const fallback = normalizeUri(item?.fallbackUri);
    if (fallback && !failedUris[fallback]) return fallback;
    return primary || fallback || null;
  };
  const isCurrentImageFailed = (uri) => {
    if (!uri) return true;
    return Boolean(failedUris[uri]);
  };

  const handleDoubleTap = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 300) {
      setZoomed((z) => !z);
    }
    lastTapRef.current = now;
  };

  const goToIndex = (idx) => {
    const clamped = Math.max(0, Math.min(items.length - 1, idx));
    setActiveIndex(clamped);
    setZoomed(false);
    try {
      flatListRef.current?.scrollToIndex({ index: clamped, animated: true });
    } catch {}
    if (onSelectGalleryItem && items[clamped]) {
      onSelectGalleryItem(items[clamped], false);
    }
  };

  return (
    <Modal
      visible={Boolean(imageItem)}
      transparent={!fullScreen}
      animationType="fade"
      onRequestClose={onClose}
    >
      <SafeContainer style={[styles.overlay, fullScreen && styles.fullScreenOverlay]}>
        <View style={[styles.card, fullScreen && styles.fullScreenCard]}>
          <View style={styles.header}>
            <View style={styles.titleCol}>
              <Text style={styles.badge}>
                🖼️ IMAGE VIEWER
                {items.length > 1 ? ` · ${activeIndex + 1} / ${items.length}` : ''}
              </Text>
              <Text style={styles.title} numberOfLines={1}>
                {currentItem?.title || 'Saved Image'}
              </Text>
            </View>
            <Pressable
              style={[styles.zoomBtn, zoomed && styles.zoomBtnActive]}
              onPress={() => setZoomed((z) => !z)}
              hitSlop={6}
            >
              <Text style={[styles.zoomBtnText, zoomed && styles.zoomBtnTextActive]}>
                {zoomed ? '1x Fit' : '🔍 2x'}
              </Text>
            </Pressable>
            {currentItem && onShare && (
              <Pressable onPress={() => onShare(currentItem)} hitSlop={8} style={styles.iconBtn}>
                <Text style={styles.iconBtnText}>📤</Text>
              </Pressable>
            )}
            {currentItem && onDelete && (
              <Pressable onPress={() => onDelete(currentItem)} hitSlop={8} style={styles.iconBtn}>
                <Text style={styles.iconBtnText}>🗑️</Text>
              </Pressable>
            )}
            <Pressable onPress={onClose} hitSlop={8} style={styles.closeBtn}>
              <Text style={styles.closeText}>✕</Text>
            </Pressable>
          </View>

          <View
            style={[styles.stage, fullScreen && styles.fullScreenStage]}
            onLayout={(e) => {
              const { width, height } = e.nativeEvent.layout;
              if (width > 0) setStageWidth(width);
              if (height > 0) setStageHeight(height);
            }}
          >
            <FlatList
              ref={flatListRef}
              data={items}
              extraData={{ zoomed, stageWidth, stageHeight, failedUris }}
              keyExtractor={(item, idx) => item.id || `img-${idx}`}
              horizontal
              pagingEnabled
              initialNumToRender={3}
              maxToRenderPerBatch={3}
              windowSize={5}
              scrollEnabled={!zoomed}
              showsHorizontalScrollIndicator={false}
              getItemLayout={(_, index) => ({
                length: stageWidth,
                offset: stageWidth * index,
                index,
              })}
              onScrollToIndexFailed={(info) => {
                setTimeout(() => {
                  flatListRef.current?.scrollToOffset({
                    offset: info.index * stageWidth,
                    animated: false,
                  });
                }, 50);
              }}
              scrollEventThrottle={16}
              onScroll={(e) => {
                const idx = Math.round(
                  e.nativeEvent.contentOffset.x / Math.max(1, stageWidth)
                );
                const clamped = Math.max(0, Math.min(items.length - 1, idx));
                setActiveIndex(clamped);
              }}
              renderItem={({ item }) => {
                const uri = getImageUri(item);
                return (
                  <View style={{ width: stageWidth, height: stageHeight }}>
                    <ScrollView
                      style={{ width: '100%', height: '100%' }}
                      contentContainerStyle={[
                        styles.scrollContent,
                        zoomed && { width: stageWidth * 1.8, height: stageHeight * 1.8 },
                      ]}
                      maximumZoomScale={3}
                      minimumZoomScale={1}
                      horizontal={zoomed}
                      showsHorizontalScrollIndicator={false}
                      showsVerticalScrollIndicator={false}
                    >
                      <Pressable style={{ width: '100%', height: '100%' }} onPress={handleDoubleTap}>
                        {uri && !isCurrentImageFailed(uri) ? (
                          <Image
                            source={
                              Platform.OS !== 'web' && isTikTokCdnUri(uri)
                                ? { uri, headers: { Referer: 'https://www.tiktok.com/' } }
                                : Platform.OS !== 'web' && isFacebookCdnUri(uri)
                                ? { uri, headers: { Referer: 'https://www.facebook.com/' } }
                                : Platform.OS !== 'web' && isInstagramCdnUri(uri)
                                ? { uri, headers: { Referer: 'https://www.instagram.com/' } }
                                : { uri }
                            }
                            style={styles.image}
                            resizeMode="contain"
                            onLoadStart={() => setLoadingUri(uri)}
                            onLoadEnd={() => setLoadingUri((current) => current === uri ? null : current)}
                            onError={() => setFailedUris((previous) => ({ ...previous, [uri]: true }))}
                          />
                        ) : (
                          <View style={styles.stateBox}>
                            <Text style={styles.errorText}>Image unavailable.</Text>
                          </View>
                        )}
                      </Pressable>
                    </ScrollView>
                  </View>
                );
              }}
            />

            {loadingUri && loadingUri === getImageUri(currentItem) && !failedUris[loadingUri] && (
              <View style={styles.loadingOverlay} pointerEvents="none">
                <ActivityIndicator size="large" color="#EEA21A" />
              </View>
            )}

            {activeIndex > 0 && !zoomed && (
              <Pressable
                style={[styles.navArrow, styles.navArrowLeft]}
                onPress={() => goToIndex(activeIndex - 1)}
              >
                <Text style={styles.navArrowText}>‹</Text>
              </Pressable>
            )}
            {activeIndex < items.length - 1 && !zoomed && (
              <Pressable
                style={[styles.navArrow, styles.navArrowRight]}
                onPress={() => goToIndex(activeIndex + 1)}
              >
                <Text style={styles.navArrowText}>›</Text>
              </Pressable>
            )}
          </View>

          <Text style={styles.hintText}>
            Double-tap or pinch to zoom · Swipe to browse
          </Text>

          <Pressable accessibilityRole="button" style={styles.doneBtn} onPress={onClose}>
            <Text style={styles.doneBtnText}>Close Viewer</Text>
          </Pressable>
        </View>
        <BentoDialogModal dialog={confirmDialog} onClose={onDismissConfirm} inline />
      </SafeContainer>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.9)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 14,
  },
  card: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: '#17171B',
    borderColor: 'rgba(238, 162, 26, 0.35)',
    borderWidth: 1,
    borderRadius: 26,
    padding: 16,
  },
  fullScreenOverlay: {
    backgroundColor: '#0A0A0C',
    padding: 0,
  },
  fullScreenCard: {
    flex: 1,
    maxWidth: '100%',
    borderWidth: 0,
    borderRadius: 0,
    backgroundColor: '#0A0A0C',
  },
  fullScreenStage: {
    flex: 1,
    height: undefined,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 6,
  },
  titleCol: {
    flex: 1,
    gap: 2,
  },
  badge: {
    color: '#EEA21A',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  title: {
    color: '#F5F5F7',
    fontSize: 14,
    fontWeight: '700',
  },
  zoomBtn: {
    backgroundColor: '#212126',
    borderColor: 'rgba(255, 255, 255, 0.14)',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  zoomBtnActive: {
    backgroundColor: '#EEA21A',
    borderColor: '#EEA21A',
  },
  zoomBtnText: {
    color: '#F5F5F7',
    fontSize: 11,
    fontWeight: '800',
  },
  zoomBtnTextActive: {
    color: '#121214',
  },
  iconBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#212126',
    justifyContent: 'center',
    alignItems: 'center',
  },
  iconBtnText: {
    fontSize: 13,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#212126',
    justifyContent: 'center',
    alignItems: 'center',
  },
  closeText: {
    color: '#8E8E93',
    fontSize: 14,
    fontWeight: '800',
  },
  stage: {
    width: '100%',
    height: 390,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#0A0A0C',
    position: 'relative',
  },
  scrollContent: {
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  stateBox: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  errorText: {
    color: '#FF8A80',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  navArrow: {
    position: 'absolute',
    top: '50%',
    marginTop: -18,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(18, 18, 20, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  navArrowLeft: {
    left: 10,
  },
  navArrowRight: {
    right: 10,
  },
  navArrowText: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '700',
    marginTop: -2,
  },
  hintText: {
    color: '#8E8E93',
    fontSize: 10,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 8,
  },
  doneBtn: {
    width: '100%',
    backgroundColor: '#EEA21A',
    borderRadius: 16,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  doneBtnText: {
    color: '#121214',
    fontSize: 14,
    fontWeight: '800',
  },
});
