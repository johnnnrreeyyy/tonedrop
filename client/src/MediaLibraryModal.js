import { useMemo, useState } from 'react';
import {
  FlatList,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { formatPlaybackTime } from './useAudioPlayer';
import { isImageExtension } from './imageMedia';
import BentoDialogModal from './BentoDialogModal';

function formatBytes(bytes) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function MediaLibraryModal({
  visible,
  initialTab = 'audio',
  history = [],
  modeIcons,
  audio,
  onPlayAudio,
  onPrevAudio,
  onNextAudio,
  onOpenNowPlaying,
  onEnqueueAudio,
  onWatchVideo,
  onViewImage,
  onShareItem,
  onDeleteItem,
  confirmDialog,
  onDismissConfirm,
  onClose,
}) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('newest'); // 'newest' | 'oldest' | 'name' | 'size'
  const [seekWidth, setSeekWidth] = useState(200);

  // Sync tab when opened from a specific Bento card
  const [lastVisible, setLastVisible] = useState(false);
  if (visible && !lastVisible) {
    setLastVisible(true);
    setActiveTab(initialTab);
    setSearch('');
  } else if (!visible && lastVisible) {
    setLastVisible(false);
  }

  const audioItems = useMemo(
    () => history.filter((h) => h?.ext === 'mp3'),
    [history]
  );
  const videoItems = useMemo(
    () => history.filter((h) => h?.ext === 'mp4'),
    [history]
  );
  const imageItems = useMemo(
    () => history.filter((h) => isImageExtension(h?.ext)),
    [history]
  );

  const filteredItems = useMemo(() => {
    const base =
      activeTab === 'audio'
        ? audioItems
        : activeTab === 'video'
        ? videoItems
        : imageItems;

    const q = search.trim().toLowerCase();
    const matched = q
      ? base.filter(
          (item) =>
            (item.title || '').toLowerCase().includes(q) ||
            (item.author || '').toLowerCase().includes(q) ||
            (item.ext || '').toLowerCase().includes(q)
        )
      : [...base];

    matched.sort((a, b) => {
      if (sortBy === 'oldest') return (a.at || 0) - (b.at || 0);
      if (sortBy === 'name') return (a.title || '').localeCompare(b.title || '');
      if (sortBy === 'size') return (b.sizeBytes || 0) - (a.sizeBytes || 0);
      return (b.at || 0) - (a.at || 0);
    });

    return matched;
  }, [activeTab, audioItems, videoItems, imageItems, search, sortBy]);

  const emptyCopy =
    activeTab === 'audio'
      ? { icon: '🎵', title: 'No audio files yet', sub: 'Download MP3s to listen offline here.' }
      : activeTab === 'video'
      ? { icon: '🎬', title: 'No videos yet', sub: 'Download MP4 clips to watch offline here.' }
      : { icon: '🖼️', title: 'No images yet', sub: 'Download photos to browse your gallery.' };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.sheet}>
          {/* Header */}
          <View style={styles.headerRow}>
            <View>
              <Text style={styles.headerSub}>TONEDROP STUDIO</Text>
              <Text style={styles.headerTitle}>Media Library</Text>
            </View>
            <Pressable onPress={onClose} style={styles.closeBtn} hitSlop={8}>
              <Text style={styles.closeText}>✕</Text>
            </Pressable>
          </View>

          {/* Category Tabs */}
          <View style={styles.tabRow}>
            <Pressable
              style={[styles.tabPill, activeTab === 'audio' && styles.tabPillActive]}
              onPress={() => setActiveTab('audio')}
            >
              <Text style={[styles.tabText, activeTab === 'audio' && styles.tabTextActive]}>
                🎵 Audio ({audioItems.length})
              </Text>
            </Pressable>
            <Pressable
              style={[styles.tabPill, activeTab === 'video' && styles.tabPillActive]}
              onPress={() => setActiveTab('video')}
            >
              <Text style={[styles.tabText, activeTab === 'video' && styles.tabTextActive]}>
                🎬 Video ({videoItems.length})
              </Text>
            </Pressable>
            <Pressable
              style={[styles.tabPill, activeTab === 'images' && styles.tabPillActive]}
              onPress={() => setActiveTab('images')}
            >
              <Text style={[styles.tabText, activeTab === 'images' && styles.tabTextActive]}>
                🖼️ Images ({imageItems.length})
              </Text>
            </Pressable>
          </View>

          {/* Search & Sort Controls */}
          <View style={styles.searchRow}>
            <TextInput
              style={styles.searchInput}
              value={search}
              onChangeText={setSearch}
              placeholder={`Search ${activeTab}…`}
              placeholderTextColor="#8E8E93"
              autoCorrect={false}
            />
            {search.length > 0 && (
              <Pressable onPress={() => setSearch('')} style={styles.clearSearchBtn}>
                <Text style={styles.clearSearchText}>✕</Text>
              </Pressable>
            )}
          </View>

          <View style={styles.sortRow}>
            {[
              { id: 'newest', label: 'Newest' },
              { id: 'oldest', label: 'Oldest' },
              { id: 'name', label: 'A–Z' },
              { id: 'size', label: 'Largest' },
            ].map((opt) => (
              <Pressable
                key={opt.id}
                style={[styles.sortPill, sortBy === opt.id && styles.sortPillActive]}
                onPress={() => setSortBy(opt.id)}
              >
                <Text style={[styles.sortText, sortBy === opt.id && styles.sortTextActive]}>
                  {opt.label}
                </Text>
              </Pressable>
            ))}
          </View>

          {/* Audio Quick Shortcuts: Now Playing, Playlists, Queue */}
          {activeTab === 'audio' && onOpenNowPlaying && (
            <View style={styles.audioShortcutsRow}>
              <Pressable
                style={styles.audioShortcutPill}
                onPress={() => onOpenNowPlaying('player')}
              >
                <Text style={styles.audioShortcutText}>🎧 Now Playing</Text>
              </Pressable>
              <Pressable
                style={styles.audioShortcutPill}
                onPress={() => onOpenNowPlaying('playlists')}
              >
                <Text style={styles.audioShortcutText}>
                  🎼 Playlists ({audio?.playlists?.length || 0})
                </Text>
              </Pressable>
              <Pressable
                style={styles.audioShortcutPill}
                onPress={() => onOpenNowPlaying('queue')}
              >
                <Text style={styles.audioShortcutText}>
                  🎶 Queue ({audio?.queue?.length || 0})
                </Text>
              </Pressable>
            </View>
          )}

          {/* Audio Player Strip (when in Audio tab and a track is loaded or available) */}
          {activeTab === 'audio' && (audio?.currentTrack || audioItems.length > 0) && (
            <View style={styles.audioBar}>
              <View style={styles.audioBarTop}>
                <Pressable
                  style={styles.audioBarInfoPress}
                  onPress={() => onOpenNowPlaying?.('player')}
                >
                  <Image
                    source={
                      audio?.currentTrack?.thumbnail
                        ? { uri: audio.currentTrack.thumbnail }
                        : modeIcons?.mp3
                    }
                    style={styles.audioBarThumb}
                    resizeMode="cover"
                  />
                  <View style={styles.audioBarMeta}>
                    <Text style={styles.audioBarTitle} numberOfLines={1}>
                      {audio?.currentTrack?.title || audioItems[0]?.title || 'Select a track'}
                    </Text>
                    <Text style={styles.audioBarSub} numberOfLines={1}>
                      {audio?.audioError
                        ? audio.audioError
                        : audio?.isLoading
                        ? 'Loading audio…'
                        : audio?.isPlaying
                        ? 'Playing now · Tap to expand'
                        : 'Paused · Tap to expand'}
                    </Text>
                  </View>
                </Pressable>
                <View style={styles.audioBarControls}>
                  <Pressable
                    onPress={audio?.toggleShuffle}
                    style={[styles.miniBtn, audio?.shuffle && styles.miniBtnActive]}
                    hitSlop={4}
                  >
                    <Text style={styles.miniBtnText}>🔀</Text>
                  </Pressable>
                  <Pressable onPress={onPrevAudio} style={styles.miniBtn} hitSlop={4}>
                    <Text style={styles.miniBtnText}>⏮</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      if (audio?.currentTrack) {
                        audio.togglePlayPause();
                      } else if (audioItems[0]) {
                        onPlayAudio(audioItems[0]);
                      }
                    }}
                    style={styles.playBtn}
                    hitSlop={4}
                  >
                    <Text style={styles.playBtnText}>
                      {audio?.isLoading ? '…' : audio?.isPlaying ? '⏸' : '▶'}
                    </Text>
                  </Pressable>
                  <Pressable onPress={onNextAudio} style={styles.miniBtn} hitSlop={4}>
                    <Text style={styles.miniBtnText}>⏭</Text>
                  </Pressable>
                  <Pressable
                    onPress={audio?.cycleRepeatMode}
                    style={[
                      styles.miniBtn,
                      audio?.repeatMode !== 'off' && styles.miniBtnActive,
                    ]}
                    hitSlop={4}
                  >
                    <Text style={styles.miniBtnText}>
                      {audio?.repeatMode === 'one' ? '🔂' : '🔁'}
                    </Text>
                  </Pressable>
                </View>
              </View>

              <Pressable
                style={styles.seekHit}
                onLayout={(e) => {
                  const w = e.nativeEvent.layout.width;
                  if (w > 0) setSeekWidth(w);
                }}
                onPress={(e) => {
                  if (!audio?.durationMs || audio.durationMs <= 0) return;
                  const x = e.nativeEvent.locationX ?? 0;
                  const ratio = Math.max(0, Math.min(1, x / Math.max(1, seekWidth)));
                  audio.seekTo(ratio * audio.durationMs);
                }}
              >
                <View style={styles.seekTrack}>
                  <View
                    style={[
                      styles.seekFill,
                      {
                        width:
                          audio?.durationMs > 0
                            ? `${Math.min(100, Math.round((audio.positionMs / audio.durationMs) * 100))}%`
                            : '0%',
                      },
                    ]}
                  />
                </View>
              </Pressable>
              <View style={styles.timeRow}>
                <Text style={styles.timeText}>{formatPlaybackTime(audio?.positionMs)}</Text>
                <Text style={styles.timeText}>{formatPlaybackTime(audio?.durationMs)}</Text>
              </View>
            </View>
          )}

          {/* Media List or 3-Column Image Gallery */}
          {activeTab === 'images' ? (
            <FlatList
              key="images-grid"
              data={filteredItems}
              numColumns={3}
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.gridContent}
              columnWrapperStyle={filteredItems.length > 0 ? styles.gridRow : undefined}
              ListEmptyComponent={
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyIcon}>{emptyCopy.icon}</Text>
                  <Text style={styles.emptyTitle}>
                    {search ? 'No matching images' : emptyCopy.title}
                  </Text>
                  <Text style={styles.emptySub}>{emptyCopy.sub}</Text>
                </View>
              }
              renderItem={({ item }) => {
                const thumb = item.localUri || item.thumbnail || item.remoteUrl;
                return (
                  <View style={styles.gridCard}>
                    <Pressable
                      style={styles.gridImgWrap}
                      onPress={() => onViewImage(item)}
                    >
                      {thumb ? (
                        <Image
                          source={{ uri: thumb }}
                          style={styles.gridImg}
                          resizeMode="cover"
                        />
                      ) : (
                        <Image
                          source={modeIcons?.jpg}
                          style={styles.gridImg}
                          resizeMode="cover"
                        />
                      )}
                      <View style={styles.gridActionsOverlay}>
                        <Pressable
                          style={styles.gridIconBtn}
                          onPress={(e) => {
                            e.stopPropagation?.();
                            onShareItem(item);
                          }}
                        >
                          <Text style={styles.gridIconText}>📤</Text>
                        </Pressable>
                        <Pressable
                          style={styles.gridIconBtn}
                          onPress={(e) => {
                            e.stopPropagation?.();
                            onDeleteItem(item);
                          }}
                        >
                          <Text style={styles.gridIconText}>🗑️</Text>
                        </Pressable>
                      </View>
                    </Pressable>
                    <Text style={styles.gridTitle} numberOfLines={1}>
                      {item.title}
                    </Text>
                  </View>
                );
              }}
            />
          ) : (
            <FlatList
              key="media-list"
              data={filteredItems}
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.listContent}
              ListEmptyComponent={
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyIcon}>{emptyCopy.icon}</Text>
                  <Text style={styles.emptyTitle}>
                    {search ? `No matching ${activeTab}` : emptyCopy.title}
                  </Text>
                  <Text style={styles.emptySub}>{emptyCopy.sub}</Text>
                </View>
              }
              renderItem={({ item }) => {
                const isActiveAudio =
                  activeTab === 'audio' && audio?.currentTrack?.id === item.id;
                const sizeText = formatBytes(item.sizeBytes);
                const durText = item.durationMs
                  ? formatPlaybackTime(item.durationMs)
                  : null;
                return (
                  <View
                    style={[styles.mediaRow, isActiveAudio && styles.mediaRowActive]}
                  >
                    <Pressable
                      style={styles.mediaRowMain}
                      onPress={() =>
                        activeTab === 'audio'
                          ? onPlayAudio(item, filteredItems)
                          : onWatchVideo(item)
                      }
                    >
                      <Image
                        source={
                          item.thumbnail
                            ? { uri: item.thumbnail }
                            : activeTab === 'audio'
                            ? modeIcons?.mp3
                            : modeIcons?.mp4
                        }
                        style={styles.rowThumb}
                        resizeMode="cover"
                      />
                      <View style={styles.rowMeta}>
                        <Text style={styles.rowTitle} numberOfLines={1}>
                          {item.title}
                        </Text>
                        <Text style={styles.rowSub} numberOfLines={1}>
                          {item.ext?.toUpperCase()}
                          {sizeText ? ` · ${sizeText}` : ''}
                          {durText ? ` · ${durText}` : ''}
                          {isActiveAudio
                            ? audio?.isPlaying
                              ? ' · Playing'
                              : ' · Paused'
                            : ''}
                        </Text>
                      </View>
                    </Pressable>

                    {activeTab === 'audio' && onEnqueueAudio && (
                      <Pressable
                        style={styles.rowActionBtn}
                        onPress={() => onEnqueueAudio(item)}
                        hitSlop={6}
                      >
                        <Text style={styles.rowActionText}>🎶</Text>
                      </Pressable>
                    )}

                    <Pressable
                      style={styles.rowActionBtn}
                      onPress={() => onShareItem(item)}
                      hitSlop={6}
                    >
                      <Text style={styles.rowActionText}>📤</Text>
                    </Pressable>
                    <Pressable
                      style={styles.rowActionBtn}
                      onPress={() => onDeleteItem(item)}
                      hitSlop={6}
                    >
                      <Text style={styles.rowActionText}>🗑️</Text>
                    </Pressable>
                  </View>
                );
              }}
            />
          )}
        </View>
        <BentoDialogModal dialog={confirmDialog} onClose={onDismissConfirm} inline />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.85)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#121214',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderTopWidth: 1,
    borderColor: 'rgba(238, 162, 26, 0.3)',
    padding: 18,
    height: '88%',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  headerSub: {
    color: '#EEA21A',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  headerTitle: {
    color: '#F5F5F7',
    fontSize: 20,
    fontWeight: '800',
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#212126',
    justifyContent: 'center',
    alignItems: 'center',
  },
  closeText: {
    color: '#F5F5F7',
    fontSize: 14,
    fontWeight: '800',
  },
  tabRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 10,
  },
  tabPill: {
    flex: 1,
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 8,
    alignItems: 'center',
  },
  tabPillActive: {
    backgroundColor: '#EEA21A',
    borderColor: '#EEA21A',
  },
  tabText: {
    color: '#8E8E93',
    fontSize: 11,
    fontWeight: '800',
  },
  tabTextActive: {
    color: '#121214',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.1)',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    marginBottom: 8,
  },
  searchInput: {
    flex: 1,
    color: '#F5F5F7',
    fontSize: 13,
    paddingVertical: 8,
  },
  clearSearchBtn: {
    padding: 4,
  },
  clearSearchText: {
    color: '#8E8E93',
    fontSize: 12,
    fontWeight: '800',
  },
  sortRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 10,
  },
  sortPill: {
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  sortPillActive: {
    backgroundColor: 'rgba(238, 162, 26, 0.16)',
    borderColor: '#EEA21A',
  },
  sortText: {
    color: '#8E8E93',
    fontSize: 11,
    fontWeight: '700',
  },
  sortTextActive: {
    color: '#EEA21A',
  },
  audioBar: {
    backgroundColor: '#17171B',
    borderColor: 'rgba(238, 162, 26, 0.3)',
    borderWidth: 1,
    borderRadius: 16,
    padding: 10,
    marginBottom: 10,
  },
  audioBarTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  audioBarInfoPress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  audioShortcutsRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 8,
  },
  audioShortcutPill: {
    flex: 1,
    backgroundColor: '#17171B',
    borderColor: 'rgba(238, 162, 26, 0.28)',
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 7,
    alignItems: 'center',
  },
  audioShortcutText: {
    color: '#EEA21A',
    fontSize: 10,
    fontWeight: '800',
  },
  audioBarThumb: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#212126',
  },
  audioBarMeta: {
    flex: 1,
  },
  audioBarTitle: {
    color: '#F5F5F7',
    fontSize: 12,
    fontWeight: '700',
  },
  audioBarSub: {
    color: '#8E8E93',
    fontSize: 10,
  },
  audioBarControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  miniBtn: {
    width: 26,
    height: 26,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  miniBtnActive: {
    backgroundColor: 'rgba(238, 162, 26, 0.2)',
  },
  miniBtnText: {
    fontSize: 12,
  },
  playBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#EEA21A',
    justifyContent: 'center',
    alignItems: 'center',
  },
  playBtnText: {
    color: '#121214',
    fontSize: 12,
    fontWeight: '900',
  },
  seekHit: {
    paddingVertical: 6,
    marginTop: 2,
  },
  seekTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.08)',
    overflow: 'hidden',
  },
  seekFill: {
    height: 4,
    backgroundColor: '#EEA21A',
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  timeText: {
    color: '#8E8E93',
    fontSize: 9,
    fontWeight: '700',
  },
  listContent: {
    paddingBottom: 24,
    gap: 8,
  },
  mediaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderRadius: 14,
    padding: 8,
    gap: 8,
  },
  mediaRowActive: {
    borderColor: '#EEA21A',
    backgroundColor: 'rgba(238, 162, 26, 0.08)',
  },
  mediaRowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rowThumb: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#212126',
  },
  rowMeta: {
    flex: 1,
  },
  rowTitle: {
    color: '#F5F5F7',
    fontSize: 13,
    fontWeight: '700',
  },
  rowSub: {
    color: '#8E8E93',
    fontSize: 11,
    marginTop: 2,
  },
  rowActionBtn: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: '#212126',
    justifyContent: 'center',
    alignItems: 'center',
  },
  rowActionText: {
    fontSize: 13,
  },
  gridContent: {
    paddingBottom: 24,
    gap: 8,
  },
  gridRow: {
    gap: 8,
  },
  gridCard: {
    flex: 1 / 3,
    gap: 4,
  },
  gridImgWrap: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#17171B',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    position: 'relative',
  },
  gridImg: {
    width: '100%',
    height: '100%',
  },
  gridActionsOverlay: {
    position: 'absolute',
    top: 4,
    right: 4,
    flexDirection: 'row',
    gap: 4,
  },
  gridIconBtn: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  gridIconText: {
    fontSize: 10,
  },
  gridTitle: {
    color: '#8E8E93',
    fontSize: 10,
    fontWeight: '600',
  },
  emptyBox: {
    paddingVertical: 48,
    alignItems: 'center',
    gap: 6,
  },
  emptyIcon: {
    fontSize: 32,
  },
  emptyTitle: {
    color: '#F5F5F7',
    fontSize: 15,
    fontWeight: '700',
  },
  emptySub: {
    color: '#8E8E93',
    fontSize: 12,
    textAlign: 'center',
  },
});
