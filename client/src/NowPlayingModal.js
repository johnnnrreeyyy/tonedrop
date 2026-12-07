import { useMemo, useState } from 'react';
import {
  FlatList,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { formatPlaybackTime } from './useAudioPlayer';
import { resolvePlaylistTracks } from './musicLibrary';
import BentoDialogModal from './BentoDialogModal';

export default function NowPlayingModal({
  visible,
  initialSection = 'player', // 'player' | 'queue' | 'playlists'
  audio,
  audioLibrary = [],
  modeIcons,
  onPlayTrack,
  onPlayPlaylist,
  onShareTrack,
  onNotify,
  onClose,
}) {
  const [section, setSection] = useState(initialSection);
  const [lastVisible, setLastVisible] = useState(false);
  const [seekWidth, setSeekWidth] = useState(280);

  const [playlistPickerTrack, setPlaylistPickerTrack] = useState(null);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [selectedPlaylistId, setSelectedPlaylistId] = useState(null);
  const [editingPlaylistId, setEditingPlaylistId] = useState(null);
  const [editingPlaylistName, setEditingPlaylistName] = useState('');
  const [addingSongsToPlaylistId, setAddingSongsToPlaylistId] = useState(null);
  const [confirmDialog, setConfirmDialog] = useState(null);

  if (visible && !lastVisible) {
    setLastVisible(true);
    setSection(initialSection || 'player');
    setPlaylistPickerTrack(null);
    setAddingSongsToPlaylistId(null);
    setEditingPlaylistId(null);
    setConfirmDialog(null);
  } else if (!visible && lastVisible) {
    setLastVisible(false);
  }

  const currentTrack = audio?.currentTrack || audio?.queue?.[audio?.currentIndex] || null;
  const queue = Array.isArray(audio?.queue) ? audio.queue : [];
  const currentIndex = Number.isInteger(audio?.currentIndex) ? audio.currentIndex : -1;
  const playlists = Array.isArray(audio?.playlists) ? audio.playlists : [];
  const recentlyPlayed = Array.isArray(audio?.recentlyPlayed) ? audio.recentlyPlayed : [];

  const activePlaylist = useMemo(
    () => playlists.find((p) => p?.id === audio?.activePlaylistId) || null,
    [playlists, audio?.activePlaylistId]
  );

  const selectedPlaylist = useMemo(
    () => playlists.find((p) => p?.id === selectedPlaylistId) || null,
    [playlists, selectedPlaylistId]
  );

  const selectedPlaylistTracks = useMemo(
    () => (selectedPlaylist ? resolvePlaylistTracks(selectedPlaylist, audioLibrary) : []),
    [selectedPlaylist, audioLibrary]
  );

  const progressRatio =
    audio?.durationMs > 0
      ? Math.max(0, Math.min(1, (audio.positionMs || 0) / audio.durationMs))
      : 0;
  const isOfflineReady = Boolean(
    currentTrack?.localUri &&
      (String(currentTrack.localUri).startsWith('file://') ||
        String(currentTrack.localUri).startsWith('content://'))
  );

  const handleCreatePlaylist = async ({ autoAddTrack = null } = {}) => {
    const trimmed = newPlaylistName.trim();
    if (!trimmed) {
      onNotify?.({ title: 'Enter playlist name', subtitle: 'Please type a name first.' });
      return;
    }
    const created = await audio?.createNewPlaylist?.({
      name: trimmed,
      trackIds: autoAddTrack?.id ? [autoAddTrack.id] : [],
    });
    setNewPlaylistName('');
    if (created) {
      setSelectedPlaylistId(created.id);
      onNotify?.({
        title: 'Playlist created',
        subtitle: autoAddTrack
          ? `Added "${autoAddTrack.title}" to ${created.name}`
          : `${created.name} is ready.`,
      });
    }
  };

  const handleRenamePlaylist = async (pl) => {
    const trimmed = editingPlaylistName.trim();
    if (!trimmed) return;
    await audio?.renameExistingPlaylist?.(pl.id, { name: trimmed });
    setEditingPlaylistId(null);
    setEditingPlaylistName('');
    onNotify?.({ title: 'Playlist renamed', subtitle: trimmed });
  };

  const confirmDeletePlaylist = (pl) => {
    setConfirmDialog({
      tone: 'danger',
      badge: 'DELETE PLAYLIST',
      title: `Delete "${pl.name}"?`,
      message: 'Your downloaded MP3 files will remain safe in your Media Library.',
      buttons: [
        {
          label: 'Delete Playlist',
          variant: 'danger',
          onPress: async () => {
            await audio?.deleteExistingPlaylist?.(pl.id);
            if (selectedPlaylistId === pl.id) setSelectedPlaylistId(null);
            onNotify?.({ title: 'Playlist deleted', subtitle: pl.name });
          },
        },
        { label: 'Cancel', variant: 'secondary' },
      ],
    });
  };

  const confirmClearQueue = () => {
    setConfirmDialog({
      tone: 'warning',
      badge: 'PLAYING QUEUE',
      title: 'Clear Playing Queue?',
      message: 'This stops current playback and empties the queue. Your saved files stay in Media Library.',
      buttons: [
        {
          label: 'Clear Queue',
          variant: 'primary',
          onPress: async () => {
            await audio?.clearQueue?.();
            onNotify?.({ title: 'Queue cleared' });
          },
        },
        { label: 'Cancel', variant: 'secondary' },
      ],
    });
  };

  const renderPlayerSection = () => (
    <ScrollView
      style={styles.scrollBody}
      contentContainerStyle={styles.playerContent}
      showsVerticalScrollIndicator={false}
    >
      {/* Album Art Card */}
      <View style={styles.artCard}>
        <Image
          source={currentTrack?.thumbnail ? { uri: currentTrack.thumbnail } : modeIcons?.mp3}
          style={styles.artImage}
          resizeMode="cover"
        />
        <View style={styles.artBadgesRow}>
          <View style={styles.artBadgeGold}>
            <Text style={styles.artBadgeGoldText}>
              {audio?.isLoading
                ? 'LOADING'
                : audio?.isPlaying
                ? 'PLAYING'
                : currentTrack
                ? 'PAUSED'
                : 'READY'}
            </Text>
          </View>
          <View style={styles.artBadgeDark}>
            <Text style={styles.artBadgeDarkText}>
              {isOfflineReady ? 'OFFLINE MP3' : 'STREAM'}
              {currentTrack?.quality ? ` · ${String(currentTrack.quality).toUpperCase()}` : ''}
            </Text>
          </View>
        </View>
      </View>

      {/* Metadata */}
      <View style={styles.metaBlock}>
        <Text style={styles.trackTitle} numberOfLines={2}>
          {currentTrack?.title || 'No Track Selected'}
        </Text>
        <Text style={styles.trackArtist} numberOfLines={1}>
          {audio?.audioError
            ? audio.audioError
            : currentTrack?.author ||
              (activePlaylist ? `From ${activePlaylist.name}` : 'Tonedrop Audio Library')}
        </Text>
      </View>

      {/* Interactive Seek Bar */}
      <View style={styles.seekSection}>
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
            <View style={[styles.seekFill, { width: `${Math.round(progressRatio * 100)}%` }]} />
            <View
              style={[
                styles.seekThumb,
                { left: `${Math.min(97, Math.max(0, Math.round(progressRatio * 100)))}%` },
              ]}
            />
          </View>
        </Pressable>
        <View style={styles.timeRow}>
          <Text style={styles.timeText}>{formatPlaybackTime(audio?.positionMs)}</Text>
          <Text style={styles.timeText}>{formatPlaybackTime(audio?.durationMs)}</Text>
        </View>
      </View>

      {/* Main Transport Controls */}
      <View style={styles.controlsRow}>
        <Pressable
          style={[styles.modeIconBtn, audio?.shuffle && styles.modeIconBtnActive]}
          onPress={audio?.toggleShuffle}
          hitSlop={8}
        >
          <Text style={[styles.modeIconText, audio?.shuffle && styles.modeIconTextActive]}>
            🔀
          </Text>
        </Pressable>

        <Pressable
          style={styles.skipBtn}
          onPress={() => {
            if (audio?.playPrev) audio.playPrev();
          }}
          hitSlop={8}
        >
          <Text style={styles.skipIcon}>⏮</Text>
        </Pressable>

        <Pressable
          style={styles.mainPlayBtn}
          onPress={() => {
            if (currentTrack) {
              audio?.togglePlayPause?.();
            } else if (audioLibrary[0]) {
              onPlayTrack?.(audioLibrary[0], audioLibrary);
            }
          }}
          hitSlop={8}
        >
          <Text style={styles.mainPlayIcon}>
            {audio?.isLoading ? '…' : audio?.isPlaying ? '⏸' : '▶'}
          </Text>
        </Pressable>

        <Pressable
          style={styles.skipBtn}
          onPress={() => {
            if (audio?.playNext) audio.playNext();
          }}
          hitSlop={8}
        >
          <Text style={styles.skipIcon}>⏭</Text>
        </Pressable>

        <Pressable
          style={[
            styles.modeIconBtn,
            audio?.repeatMode && audio.repeatMode !== 'off' && styles.modeIconBtnActive,
          ]}
          onPress={audio?.cycleRepeatMode}
          hitSlop={8}
        >
          <Text
            style={[
              styles.modeIconText,
              audio?.repeatMode && audio.repeatMode !== 'off' && styles.modeIconTextActive,
            ]}
          >
            {audio?.repeatMode === 'one' ? '🔂' : '🔁'}
          </Text>
        </Pressable>
      </View>

      {/* Secondary Quick Actions */}
      <View style={styles.quickActionsRow}>
        <Pressable
          style={styles.quickActionPill}
          onPress={() => currentTrack && setPlaylistPickerTrack(currentTrack)}
          disabled={!currentTrack}
        >
          <Text style={styles.quickActionText}>+ Playlist</Text>
        </Pressable>
        <Pressable
          style={styles.quickActionPill}
          onPress={() => audio?.restart?.()}
          disabled={!currentTrack}
        >
          <Text style={styles.quickActionText}>⟲ Restart</Text>
        </Pressable>
        <Pressable
          style={styles.quickActionPill}
          onPress={() => currentTrack && onShareTrack?.(currentTrack)}
          disabled={!currentTrack}
        >
          <Text style={styles.quickActionText}>📤 Share</Text>
        </Pressable>
      </View>

      {/* Expandable Playing Queue Footer Strip */}
      <Pressable style={styles.queueDrawerStrip} onPress={() => setSection('queue')}>
        <View style={styles.queueDrawerLeft}>
          <Text style={styles.queueDrawerIcon}>🎶</Text>
          <Text style={styles.queueDrawerLabel}>
            Playing Queue · {queue.length} {queue.length === 1 ? 'song' : 'songs'}
          </Text>
        </View>
        <Text style={styles.queueDrawerChevron}>Open ›</Text>
      </Pressable>
    </ScrollView>
  );

  const renderQueueSection = () => (
    <View style={styles.sectionWrap}>
      <View style={styles.sectionHeaderRow}>
        <View>
          <Text style={styles.sectionHeading}>Playing Queue</Text>
          <Text style={styles.sectionSub}>
            {activePlaylist
              ? `Playlist: ${activePlaylist.name}`
              : queue.length > 0
              ? `${queue.length} tracks queued · ${audio?.shuffle ? 'Shuffled' : 'In order'}`
              : 'No active queue'}
          </Text>
        </View>
        {queue.length > 0 && (
          <Pressable style={styles.clearBtn} onPress={confirmClearQueue}>
            <Text style={styles.clearBtnText}>Clear</Text>
          </Pressable>
        )}
      </View>

      <FlatList
        data={queue}
        keyExtractor={(item, idx) => `${item?.id || 'q'}-${idx}`}
        contentContainerStyle={styles.listPad}
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <Text style={styles.emptyIcon}>🎧</Text>
            <Text style={styles.emptyTitle}>Queue is empty</Text>
            <Text style={styles.emptySub}>
              Play any downloaded MP3 or playlist to build your queue.
            </Text>
          </View>
        }
        renderItem={({ item, index }) => {
          const isCurrent = index === currentIndex;
          return (
            <View style={[styles.trackRow, isCurrent && styles.trackRowActive]}>
              <Pressable
                style={styles.trackRowMain}
                onPress={() => audio?.skipToQueueIndex?.(index, { autoPlay: true })}
              >
                <Image
                  source={item?.thumbnail ? { uri: item.thumbnail } : modeIcons?.mp3}
                  style={styles.rowThumb}
                  resizeMode="cover"
                />
                <View style={styles.rowMeta}>
                  <Text
                    style={[styles.rowTitle, isCurrent && styles.rowTitleActive]}
                    numberOfLines={1}
                  >
                    {isCurrent ? '▶ ' : `${index + 1}. `}
                    {item?.title || 'Track'}
                  </Text>
                  <Text style={styles.rowSub} numberOfLines={1}>
                    {item?.author || 'MP3'}
                    {item?.durationMs ? ` · ${formatPlaybackTime(item.durationMs)}` : ''}
                    {item?.localUri ? ' · Offline' : ''}
                  </Text>
                </View>
              </Pressable>

              <Pressable
                style={styles.smallIconBtn}
                onPress={() => index > 0 && audio?.moveQueueTrack?.(index, index - 1)}
                disabled={index === 0}
              >
                <Text style={[styles.smallIconText, index === 0 && styles.disabledText]}>↑</Text>
              </Pressable>
              <Pressable
                style={styles.smallIconBtn}
                onPress={() =>
                  index + 1 < queue.length && audio?.moveQueueTrack?.(index, index + 1)
                }
                disabled={index + 1 >= queue.length}
              >
                <Text
                  style={[
                    styles.smallIconText,
                    index + 1 >= queue.length && styles.disabledText,
                  ]}
                >
                  ↓
                </Text>
              </Pressable>
              <Pressable
                style={styles.smallIconBtn}
                onPress={() => audio?.removeQueueTrack?.(index)}
              >
                <Text style={styles.smallIconText}>✕</Text>
              </Pressable>
            </View>
          );
        }}
        ListFooterComponent={
          recentlyPlayed.length > 0 ? (
            <View style={styles.recentBlock}>
              <Text style={styles.recentHeader}>RECENTLY PLAYED</Text>
              {recentlyPlayed.slice(0, 8).map((item) => (
                <View key={`recent-${item.id}`} style={styles.trackRow}>
                  <Pressable
                    style={styles.trackRowMain}
                    onPress={() => onPlayTrack?.(item, audioLibrary)}
                  >
                    <Image
                      source={item?.thumbnail ? { uri: item.thumbnail } : modeIcons?.mp3}
                      style={styles.rowThumb}
                      resizeMode="cover"
                    />
                    <View style={styles.rowMeta}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {item.title}
                      </Text>
                      <Text style={styles.rowSub} numberOfLines={1}>
                        {item.author || 'MP3'} · Tap to play
                      </Text>
                    </View>
                  </Pressable>
                  <Pressable
                    style={styles.addQueuePill}
                    onPress={() => {
                      audio?.enqueueTrack?.(item);
                      onNotify?.({ title: 'Added to queue', subtitle: item.title });
                    }}
                  >
                    <Text style={styles.addQueuePillText}>+ Queue</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null
        }
      />
    </View>
  );

  const renderPlaylistsSection = () => {
    if (selectedPlaylist) {
      const playlistSet = new Set(selectedPlaylist.trackIds || []);
      const unaddedSongs = audioLibrary.filter((t) => !playlistSet.has(String(t.id)));

      return (
        <View style={styles.sectionWrap}>
          <View style={styles.playlistDetailTop}>
            <Pressable
              style={styles.backBtn}
              onPress={() => {
                setSelectedPlaylistId(null);
                setAddingSongsToPlaylistId(null);
              }}
            >
              <Text style={styles.backBtnText}>‹ Back</Text>
            </Pressable>
            <View style={{ flex: 1 }}>
              <Text style={styles.sectionHeading} numberOfLines={1}>
                {selectedPlaylist.name}
              </Text>
              <Text style={styles.sectionSub}>
                {selectedPlaylistTracks.length}{' '}
                {selectedPlaylistTracks.length === 1 ? 'song' : 'songs'}
              </Text>
            </View>
            <Pressable
              style={styles.addSongsToggleBtn}
              onPress={() =>
                setAddingSongsToPlaylistId((prev) =>
                  prev === selectedPlaylist.id ? null : selectedPlaylist.id
                )
              }
            >
              <Text style={styles.addSongsToggleText}>
                {addingSongsToPlaylistId === selectedPlaylist.id ? 'Done' : '+ Add Songs'}
              </Text>
            </Pressable>
          </View>

          {selectedPlaylistTracks.length > 0 && (
            <View style={styles.playlistActionBar}>
              <Pressable
                style={styles.playAllBtn}
                onPress={() =>
                  onPlayPlaylist?.(selectedPlaylist, { startIndex: 0, shuffle: false })
                }
              >
                <Text style={styles.playAllBtnText}>▶ Play All</Text>
              </Pressable>
              <Pressable
                style={styles.shuffleAllBtn}
                onPress={() =>
                  onPlayPlaylist?.(selectedPlaylist, { startIndex: 0, shuffle: true })
                }
              >
                <Text style={styles.shuffleAllBtnText}>🔀 Shuffle</Text>
              </Pressable>
            </View>
          )}

          {addingSongsToPlaylistId === selectedPlaylist.id ? (
            <FlatList
              data={unaddedSongs}
              keyExtractor={(item) => `pick-${item.id}`}
              contentContainerStyle={styles.listPad}
              ListEmptyComponent={
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyTitle}>All MP3s are already in this playlist</Text>
                  <Text style={styles.emptySub}>Download more MP3s to add them here.</Text>
                </View>
              }
              renderItem={({ item }) => (
                <Pressable
                  style={styles.trackRow}
                  onPress={async () => {
                    await audio?.addTracksToExistingPlaylist?.(selectedPlaylist.id, [item.id]);
                    onNotify?.({
                      title: 'Added to playlist',
                      subtitle: `${item.title} → ${selectedPlaylist.name}`,
                    });
                  }}
                >
                  <Image
                    source={item?.thumbnail ? { uri: item.thumbnail } : modeIcons?.mp3}
                    style={styles.rowThumb}
                    resizeMode="cover"
                  />
                  <View style={styles.rowMeta}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {item.title}
                    </Text>
                    <Text style={styles.rowSub} numberOfLines={1}>
                      {item.author || 'MP3'}
                    </Text>
                  </View>
                  <View style={styles.addQueuePill}>
                    <Text style={styles.addQueuePillText}>+ Add</Text>
                  </View>
                </Pressable>
              )}
            />
          ) : (
            <FlatList
              data={selectedPlaylistTracks}
              keyExtractor={(item, idx) => `${selectedPlaylist.id}-${item.id}-${idx}`}
              contentContainerStyle={styles.listPad}
              ListEmptyComponent={
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyIcon}>💿</Text>
                  <Text style={styles.emptyTitle}>Playlist is empty</Text>
                  <Text style={styles.emptySub}>Tap "+ Add Songs" to add downloaded MP3s.</Text>
                </View>
              }
              renderItem={({ item, index }) => {
                const isPlayingThis =
                  audio?.currentTrack?.id === item.id &&
                  audio?.activePlaylistId === selectedPlaylist.id;
                return (
                  <View style={[styles.trackRow, isPlayingThis && styles.trackRowActive]}>
                    <Pressable
                      style={styles.trackRowMain}
                      onPress={() =>
                        onPlayPlaylist?.(selectedPlaylist, { startIndex: index, shuffle: false })
                      }
                    >
                      <Image
                        source={item?.thumbnail ? { uri: item.thumbnail } : modeIcons?.mp3}
                        style={styles.rowThumb}
                        resizeMode="cover"
                      />
                      <View style={styles.rowMeta}>
                        <Text
                          style={[styles.rowTitle, isPlayingThis && styles.rowTitleActive]}
                          numberOfLines={1}
                        >
                          {index + 1}. {item.title}
                        </Text>
                        <Text style={styles.rowSub} numberOfLines={1}>
                          {item.author || 'MP3'}
                          {item.durationMs ? ` · ${formatPlaybackTime(item.durationMs)}` : ''}
                        </Text>
                      </View>
                    </Pressable>
                    <Pressable
                      style={styles.smallIconBtn}
                      onPress={() =>
                        index > 0 &&
                        audio?.moveTrackInPlaylist?.(selectedPlaylist.id, index, index - 1)
                      }
                      disabled={index === 0}
                    >
                      <Text style={[styles.smallIconText, index === 0 && styles.disabledText]}>
                        ↑
                      </Text>
                    </Pressable>
                    <Pressable
                      style={styles.smallIconBtn}
                      onPress={() =>
                        audio?.removeTrackFromExistingPlaylist?.(selectedPlaylist.id, item.id)
                      }
                    >
                      <Text style={styles.smallIconText}>✕</Text>
                    </Pressable>
                  </View>
                );
              }}
            />
          )}
        </View>
      );
    }

    return (
      <View style={styles.sectionWrap}>
        <View style={styles.createPlaylistRow}>
          <TextInput
            style={styles.playlistInput}
            placeholder="New playlist name…"
            placeholderTextColor="#6B6B72"
            value={newPlaylistName}
            onChangeText={setNewPlaylistName}
            onSubmitEditing={() => handleCreatePlaylist()}
          />
          <Pressable style={styles.createBtn} onPress={() => handleCreatePlaylist()}>
            <Text style={styles.createBtnText}>+ Create</Text>
          </Pressable>
        </View>

        <FlatList
          data={playlists}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listPad}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyIcon}>🎼</Text>
              <Text style={styles.emptyTitle}>No playlists yet</Text>
              <Text style={styles.emptySub}>
                Create a playlist above to organize your downloaded MP3 songs.
              </Text>
            </View>
          }
          renderItem={({ item }) => {
            const tracks = resolvePlaylistTracks(item, audioLibrary);
            const cover = tracks.find((t) => t?.thumbnail)?.thumbnail;
            const isEditing = editingPlaylistId === item.id;
            return (
              <View style={styles.playlistCard}>
                {isEditing ? (
                  <View style={styles.renameRow}>
                    <TextInput
                      style={styles.renameInput}
                      value={editingPlaylistName}
                      onChangeText={setEditingPlaylistName}
                      autoFocus
                      onSubmitEditing={() => handleRenamePlaylist(item)}
                    />
                    <Pressable
                      style={styles.saveRenameBtn}
                      onPress={() => handleRenamePlaylist(item)}
                    >
                      <Text style={styles.saveRenameText}>Save</Text>
                    </Pressable>
                    <Pressable
                      style={styles.cancelRenameBtn}
                      onPress={() => setEditingPlaylistId(null)}
                    >
                      <Text style={styles.cancelRenameText}>✕</Text>
                    </Pressable>
                  </View>
                ) : (
                  <View style={styles.playlistCardRow}>
                    <Pressable
                      style={styles.playlistCardMain}
                      onPress={() => setSelectedPlaylistId(item.id)}
                    >
                      <Image
                        source={cover ? { uri: cover } : modeIcons?.mp3}
                        style={styles.playlistCover}
                        resizeMode="cover"
                      />
                      <View style={styles.rowMeta}>
                        <Text style={styles.rowTitle} numberOfLines={1}>
                          {item.name}
                        </Text>
                        <Text style={styles.rowSub} numberOfLines={1}>
                          {tracks.length} {tracks.length === 1 ? 'song' : 'songs'}
                        </Text>
                      </View>
                    </Pressable>

                    {tracks.length > 0 && (
                      <Pressable
                        style={styles.plPlayBtn}
                        onPress={() =>
                          onPlayPlaylist?.(item, { startIndex: 0, shuffle: false })
                        }
                      >
                        <Text style={styles.plPlayBtnText}>▶</Text>
                      </Pressable>
                    )}
                    <Pressable
                      style={styles.smallIconBtn}
                      onPress={() => {
                        setEditingPlaylistId(item.id);
                        setEditingPlaylistName(item.name);
                      }}
                    >
                      <Text style={styles.smallIconText}>✏️</Text>
                    </Pressable>
                    <Pressable
                      style={styles.smallIconBtn}
                      onPress={() => confirmDeletePlaylist(item)}
                    >
                      <Text style={styles.smallIconText}>🗑️</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            );
          }}
        />
      </View>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" transparent={false} onRequestClose={onClose}>
      <SafeAreaView style={styles.root}>
        {/* Top Bar */}
        <View style={styles.topHeader}>
          <Pressable style={styles.collapseBtn} onPress={onClose} hitSlop={8}>
            <Text style={styles.collapseText}>⌄</Text>
          </Pressable>
          <View style={styles.headerCenter}>
            <Text style={styles.headerEyebrow}>TONEDROP AUDIO</Text>
            <Text style={styles.headerSub} numberOfLines={1}>
              {activePlaylist ? activePlaylist.name : `${audioLibrary.length} MP3s in Library`}
            </Text>
          </View>
          <View style={styles.collapseBtn} />
        </View>

        {/* Section Tabs */}
        <View style={styles.tabsRow}>
          {[
            { id: 'player', label: 'Now Playing' },
            { id: 'queue', label: `Queue (${queue.length})` },
            { id: 'playlists', label: `Playlists (${playlists.length})` },
          ].map((tab) => (
            <Pressable
              key={tab.id}
              style={[styles.tabPill, section === tab.id && styles.tabPillActive]}
              onPress={() => setSection(tab.id)}
            >
              <Text style={[styles.tabText, section === tab.id && styles.tabTextActive]}>
                {tab.label}
              </Text>
            </Pressable>
          ))}
        </View>

        {section === 'player'
          ? renderPlayerSection()
          : section === 'queue'
          ? renderQueueSection()
          : renderPlaylistsSection()}

        {/* Add-to-Playlist Picker Overlay */}
        {playlistPickerTrack && (
          <View style={styles.pickerOverlay}>
            <View style={styles.pickerSheet}>
              <View style={styles.pickerHeader}>
                <Text style={styles.pickerTitle}>Add to Playlist</Text>
                <Pressable onPress={() => setPlaylistPickerTrack(null)}>
                  <Text style={styles.pickerClose}>✕</Text>
                </Pressable>
              </View>
              <Text style={styles.pickerTrackName} numberOfLines={1}>
                {playlistPickerTrack.title}
              </Text>

              <View style={styles.createPlaylistRow}>
                <TextInput
                  style={styles.playlistInput}
                  placeholder="Create new playlist…"
                  placeholderTextColor="#6B6B72"
                  value={newPlaylistName}
                  onChangeText={setNewPlaylistName}
                />
                <Pressable
                  style={styles.createBtn}
                  onPress={() => handleCreatePlaylist({ autoAddTrack: playlistPickerTrack })}
                >
                  <Text style={styles.createBtnText}>+ Create</Text>
                </Pressable>
              </View>

              <ScrollView style={{ maxHeight: 240 }}>
                {playlists.map((pl) => {
                  const hasTrack = (pl.trackIds || []).includes(String(playlistPickerTrack.id));
                  return (
                    <Pressable
                      key={`pick-pl-${pl.id}`}
                      style={[styles.trackRow, hasTrack && styles.trackRowActive]}
                      onPress={async () => {
                        if (hasTrack) {
                          await audio?.removeTrackFromExistingPlaylist?.(
                            pl.id,
                            playlistPickerTrack.id
                          );
                          onNotify?.({ title: 'Removed from playlist', subtitle: pl.name });
                        } else {
                          await audio?.addTracksToExistingPlaylist?.(pl.id, [
                            playlistPickerTrack.id,
                          ]);
                          onNotify?.({ title: 'Added to playlist', subtitle: pl.name });
                        }
                      }}
                    >
                      <Text style={[styles.rowTitle, { flex: 1 }]} numberOfLines={1}>
                        {pl.name}
                      </Text>
                      <Text style={styles.checkBadge}>{hasTrack ? '✓ Added' : '+ Add'}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          </View>
        )}

        <BentoDialogModal
          dialog={confirmDialog}
          onClose={() => setConfirmDialog(null)}
          inline
        />
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0E0E10',
    paddingHorizontal: 18,
    paddingBottom: 14,
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
  },
  collapseBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  collapseText: {
    color: '#F5F5F7',
    fontSize: 20,
    fontWeight: '800',
    marginTop: -4,
  },
  headerCenter: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 10,
  },
  headerEyebrow: {
    color: '#EEA21A',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  headerSub: {
    color: '#8E8E93',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  tabsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 14,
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
    fontSize: 12,
    fontWeight: '800',
  },
  tabTextActive: {
    color: '#121214',
  },
  scrollBody: {
    flex: 1,
  },
  playerContent: {
    paddingBottom: 24,
  },
  artCard: {
    width: '100%',
    aspectRatio: 1,
    maxHeight: 330,
    alignSelf: 'center',
    borderRadius: 24,
    overflow: 'hidden',
    backgroundColor: '#17171B',
    borderColor: 'rgba(238, 162, 26, 0.35)',
    borderWidth: 1.5,
    marginBottom: 18,
  },
  artImage: {
    width: '100%',
    height: '100%',
  },
  artBadgesRow: {
    position: 'absolute',
    bottom: 12,
    left: 12,
    right: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  artBadgeGold: {
    backgroundColor: 'rgba(238, 162, 26, 0.92)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  artBadgeGoldText: {
    color: '#121214',
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  artBadgeDark: {
    backgroundColor: 'rgba(14, 14, 16, 0.85)',
    borderColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  artBadgeDarkText: {
    color: '#F5F5F7',
    fontSize: 10,
    fontWeight: '800',
  },
  metaBlock: {
    marginBottom: 16,
  },
  trackTitle: {
    color: '#F5F5F7',
    fontSize: 20,
    fontWeight: '800',
  },
  trackArtist: {
    color: '#8E8E93',
    fontSize: 13,
    fontWeight: '600',
    marginTop: 4,
  },
  seekSection: {
    marginBottom: 16,
  },
  seekHit: {
    paddingVertical: 10,
  },
  seekTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: '#242429',
    justifyContent: 'center',
  },
  seekFill: {
    height: 6,
    borderRadius: 3,
    backgroundColor: '#EEA21A',
  },
  seekThumb: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#F5F5F7',
    borderWidth: 2,
    borderColor: '#EEA21A',
    marginLeft: -7,
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  timeText: {
    color: '#8E8E93',
    fontSize: 11,
    fontWeight: '700',
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 18,
    paddingHorizontal: 6,
  },
  modeIconBtn: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeIconBtnActive: {
    backgroundColor: 'rgba(238, 162, 26, 0.18)',
    borderColor: '#EEA21A',
  },
  modeIconText: {
    fontSize: 17,
    opacity: 0.75,
  },
  modeIconTextActive: {
    opacity: 1,
  },
  skipBtn: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipIcon: {
    color: '#F5F5F7',
    fontSize: 20,
  },
  mainPlayBtn: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: '#EEA21A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainPlayIcon: {
    color: '#121214',
    fontSize: 24,
    fontWeight: '900',
  },
  quickActionsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 16,
  },
  quickActionPill: {
    flex: 1,
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.1)',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  quickActionText: {
    color: '#F5F5F7',
    fontSize: 12,
    fontWeight: '700',
  },
  queueDrawerStrip: {
    backgroundColor: '#17171B',
    borderColor: 'rgba(238, 162, 26, 0.25)',
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  queueDrawerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  queueDrawerIcon: {
    fontSize: 15,
  },
  queueDrawerLabel: {
    color: '#F5F5F7',
    fontSize: 13,
    fontWeight: '700',
  },
  queueDrawerChevron: {
    color: '#EEA21A',
    fontSize: 12,
    fontWeight: '800',
  },
  sectionWrap: {
    flex: 1,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  sectionHeading: {
    color: '#F5F5F7',
    fontSize: 16,
    fontWeight: '800',
  },
  sectionSub: {
    color: '#8E8E93',
    fontSize: 12,
    marginTop: 2,
  },
  clearBtn: {
    backgroundColor: '#212126',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  clearBtnText: {
    color: '#EEA21A',
    fontSize: 12,
    fontWeight: '800',
  },
  listPad: {
    paddingBottom: 24,
    gap: 8,
  },
  trackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderRadius: 14,
    padding: 8,
    gap: 8,
  },
  trackRowActive: {
    borderColor: '#EEA21A',
    backgroundColor: 'rgba(238, 162, 26, 0.1)',
  },
  trackRowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rowThumb: {
    width: 42,
    height: 42,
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
  rowTitleActive: {
    color: '#EEA21A',
  },
  rowSub: {
    color: '#8E8E93',
    fontSize: 11,
    marginTop: 2,
  },
  smallIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: '#212126',
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallIconText: {
    color: '#F5F5F7',
    fontSize: 13,
    fontWeight: '700',
  },
  disabledText: {
    opacity: 0.28,
  },
  recentBlock: {
    marginTop: 18,
    gap: 8,
  },
  recentHeader: {
    color: '#EEA21A',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    marginBottom: 2,
  },
  addQueuePill: {
    backgroundColor: 'rgba(238, 162, 26, 0.18)',
    borderColor: '#EEA21A',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  addQueuePillText: {
    color: '#EEA21A',
    fontSize: 11,
    fontWeight: '800',
  },
  createPlaylistRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 12,
  },
  playlistInput: {
    flex: 1,
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.12)',
    borderWidth: 1,
    borderRadius: 12,
    color: '#F5F5F7',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  createBtn: {
    backgroundColor: '#EEA21A',
    borderRadius: 12,
    paddingHorizontal: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  createBtnText: {
    color: '#121214',
    fontSize: 12,
    fontWeight: '900',
  },
  playlistCard: {
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderRadius: 16,
    padding: 10,
  },
  playlistCardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  playlistCardMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  playlistCover: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: '#212126',
  },
  plPlayBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#EEA21A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  plPlayBtnText: {
    color: '#121214',
    fontSize: 13,
    fontWeight: '900',
  },
  renameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  renameInput: {
    flex: 1,
    backgroundColor: '#0E0E10',
    borderColor: '#EEA21A',
    borderWidth: 1,
    borderRadius: 10,
    color: '#F5F5F7',
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
  },
  saveRenameBtn: {
    backgroundColor: '#EEA21A',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  saveRenameText: {
    color: '#121214',
    fontSize: 12,
    fontWeight: '800',
  },
  cancelRenameBtn: {
    backgroundColor: '#212126',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  cancelRenameText: {
    color: '#F5F5F7',
    fontSize: 12,
    fontWeight: '800',
  },
  playlistDetailTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 12,
  },
  backBtn: {
    backgroundColor: '#17171B',
    borderColor: 'rgba(255,255,255,0.1)',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  backBtnText: {
    color: '#EEA21A',
    fontSize: 13,
    fontWeight: '800',
  },
  addSongsToggleBtn: {
    backgroundColor: 'rgba(238, 162, 26, 0.16)',
    borderColor: '#EEA21A',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  addSongsToggleText: {
    color: '#EEA21A',
    fontSize: 12,
    fontWeight: '800',
  },
  playlistActionBar: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 12,
  },
  playAllBtn: {
    flex: 1,
    backgroundColor: '#EEA21A',
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  playAllBtnText: {
    color: '#121214',
    fontSize: 13,
    fontWeight: '900',
  },
  shuffleAllBtn: {
    flex: 1,
    backgroundColor: '#17171B',
    borderColor: 'rgba(238, 162, 26, 0.45)',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  shuffleAllBtnText: {
    color: '#EEA21A',
    fontSize: 13,
    fontWeight: '800',
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 40,
    paddingHorizontal: 20,
  },
  emptyIcon: {
    fontSize: 32,
    marginBottom: 8,
  },
  emptyTitle: {
    color: '#F5F5F7',
    fontSize: 15,
    fontWeight: '800',
    marginBottom: 4,
    textAlign: 'center',
  },
  emptySub: {
    color: '#8E8E93',
    fontSize: 12,
    textAlign: 'center',
  },
  pickerOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.8)',
    justifyContent: 'flex-end',
  },
  pickerSheet: {
    backgroundColor: '#121214',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: 'rgba(238, 162, 26, 0.35)',
    padding: 18,
  },
  pickerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  pickerTitle: {
    color: '#F5F5F7',
    fontSize: 16,
    fontWeight: '800',
  },
  pickerClose: {
    color: '#8E8E93',
    fontSize: 18,
    fontWeight: '800',
  },
  pickerTrackName: {
    color: '#EEA21A',
    fontSize: 12,
    fontWeight: '700',
    marginTop: 4,
    marginBottom: 12,
  },
  checkBadge: {
    color: '#EEA21A',
    fontSize: 12,
    fontWeight: '800',
    paddingHorizontal: 6,
  },
});
