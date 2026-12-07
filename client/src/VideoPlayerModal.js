import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import BentoDialogModal from './BentoDialogModal';

const PLAYBACK_SPEEDS = [0.5, 1.0, 1.25, 1.5, 2.0];

function NativeOrWebVideoSurface({ uri, speed, onError, onDuration }) {
  const [isReady, setIsReady] = useState(false);
  const webVideoRef = useRef(null);

  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
    p.playbackRate = speed;
    p.play();
  });

  useEffect(() => {
    if (Platform.OS === 'web') {
      if (webVideoRef.current) webVideoRef.current.playbackRate = speed;
      return;
    }
    if (player) {
      try {
        player.playbackRate = speed;
      } catch {}
    }
  }, [speed, player]);

  useEffect(() => {
    if (!player) return;
    const sub = player.addListener('statusChange', (ev) => {
      if (ev.status === 'readyToPlay') {
        setIsReady(true);
        if (player.duration > 0 && onDuration) {
          onDuration(Math.round(player.duration * 1000));
        }
      } else if (ev.status === 'error') {
        onError(ev.error?.message || 'Could not play this video file.');
      }
    });
    return () => {
      sub.remove();
    };
  }, [player, onError, onDuration]);

  if (Platform.OS === 'web') {
    return (
      <View style={styles.videoFrame}>
        <video
          ref={webVideoRef}
          src={uri}
          controls
          autoPlay
          playsInline
          style={{ width: '100%', height: '100%', borderRadius: 16, backgroundColor: '#000' }}
          onLoadedMetadata={() => {
            if (webVideoRef.current?.duration && onDuration) {
              onDuration(Math.round(webVideoRef.current.duration * 1000));
            }
          }}
          onCanPlay={() => setIsReady(true)}
          onError={() => onError('Could not load video playback.')}
        />
      </View>
    );
  }

  return (
    <View style={styles.videoFrame}>
      <VideoView
        player={player}
        style={styles.videoView}
        nativeControls
        allowsFullscreen
        allowsPictureInPicture
        contentFit="contain"
      />
      {!isReady && (
        <View style={styles.loadingOverlay} pointerEvents="none">
          <ActivityIndicator size="large" color="#EEA21A" />
          <Text style={styles.loadingText}>Loading video…</Text>
        </View>
      )}
    </View>
  );
}

export default function VideoPlayerModal({
  videoItem,
  loading,
  error,
  onDuration,
  onShare,
  onDelete,
  confirmDialog,
  onDismissConfirm,
  onClose,
}) {
  const [playbackError, setPlaybackError] = useState('');
  const [speed, setSpeed] = useState(1.0);

  useEffect(() => {
    setPlaybackError('');
    setSpeed(1.0);
  }, [videoItem?.viewUri]);

  const activeError = error || playbackError;

  return (
    <Modal
      visible={Boolean(videoItem) || loading}
      transparent
      animationType="fade"
      supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.titleCol}>
              <Text style={styles.badge}>🎬 IN-APP VIDEO PLAYER</Text>
              <Text style={styles.title} numberOfLines={1}>
                {videoItem?.title || 'Loading Video…'}
              </Text>
            </View>
            {videoItem && onShare && (
              <Pressable onPress={() => onShare(videoItem)} hitSlop={8} style={styles.iconBtn}>
                <Text style={styles.iconBtnText}>📤</Text>
              </Pressable>
            )}
            {videoItem && onDelete && (
              <Pressable onPress={() => onDelete(videoItem)} hitSlop={8} style={styles.iconBtn}>
                <Text style={styles.iconBtnText}>🗑️</Text>
              </Pressable>
            )}
            <Pressable onPress={onClose} hitSlop={8} style={styles.closeBtn}>
              <Text style={styles.closeText}>✕</Text>
            </Pressable>
          </View>

          {loading ? (
            <View style={styles.stateBox}>
              <ActivityIndicator size="large" color="#EEA21A" />
              <Text style={styles.stateText}>Preparing video for playback…</Text>
            </View>
          ) : activeError ? (
            <View style={styles.stateBox}>
              <Text style={styles.errorText}>⚠️ {activeError}</Text>
            </View>
          ) : videoItem?.viewUri ? (
            <>
              <NativeOrWebVideoSurface
                uri={videoItem.viewUri}
                speed={speed}
                onError={setPlaybackError}
                onDuration={(ms) => onDuration && onDuration(videoItem, ms)}
              />
              {/* Playback Speed Controls */}
              <View style={styles.speedRow}>
                <Text style={styles.speedLabel}>Speed</Text>
                <View style={styles.speedPills}>
                  {PLAYBACK_SPEEDS.map((s) => (
                    <Pressable
                      key={`spd-${s}`}
                      style={[styles.speedPill, speed === s && styles.speedPillActive]}
                      onPress={() => setSpeed(s)}
                    >
                      <Text style={[styles.speedPillText, speed === s && styles.speedPillTextActive]}>
                        {s}x
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            </>
          ) : null}

          <Pressable style={styles.doneBtn} onPress={onClose}>
            <Text style={styles.doneBtnText}>Close Player</Text>
          </Pressable>
        </View>
        <BentoDialogModal dialog={confirmDialog} onClose={onDismissConfirm} inline />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.88)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  card: {
    width: '100%',
    maxWidth: 480,
    backgroundColor: '#17171B',
    borderColor: 'rgba(238, 162, 26, 0.35)',
    borderWidth: 1,
    borderRadius: 26,
    padding: 16,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 8,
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
  videoFrame: {
    width: '100%',
    height: 260,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#000',
    position: 'relative',
  },
  videoView: {
    width: '100%',
    height: '100%',
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
  },
  loadingText: {
    color: '#F5F5F7',
    fontSize: 12,
    fontWeight: '600',
  },
  speedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    gap: 8,
  },
  speedLabel: {
    color: '#8E8E93',
    fontSize: 11,
    fontWeight: '700',
  },
  speedPills: {
    flexDirection: 'row',
    gap: 6,
  },
  speedPill: {
    backgroundColor: '#212126',
    borderColor: 'rgba(255,255,255,0.1)',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  speedPillActive: {
    backgroundColor: '#EEA21A',
    borderColor: '#EEA21A',
  },
  speedPillText: {
    color: '#F5F5F7',
    fontSize: 11,
    fontWeight: '700',
  },
  speedPillTextActive: {
    color: '#121214',
    fontWeight: '800',
  },
  stateBox: {
    width: '100%',
    height: 200,
    borderRadius: 16,
    backgroundColor: '#0E0E10',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
    gap: 10,
  },
  stateText: {
    color: '#8E8E93',
    fontSize: 13,
    fontWeight: '600',
  },
  errorText: {
    color: '#FF8A80',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  doneBtn: {
    width: '100%',
    backgroundColor: '#EEA21A',
    borderRadius: 16,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 12,
  },
  doneBtnText: {
    color: '#121214',
    fontSize: 14,
    fontWeight: '800',
  },
});
