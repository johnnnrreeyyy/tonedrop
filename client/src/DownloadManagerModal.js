import { FlatList, Image, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const LABELS = {
  queued: 'Waiting in queue',
  serverQueued: 'Waiting in server queue',
  initializing: 'Initializing download',
  retrieving: 'Retrieving media information',
  converting: 'Converting media',
  downloading: 'Downloading media',
  waiting: 'Waiting for internet connection',
  verifying: 'Verifying downloaded file',
  saving: 'Saving to gallery',
  paused: 'Download paused',
  completed: 'Download completed',
  failed: 'Download failed',
  cancelled: 'Download cancelled',
};

const ACTIVE_STATUSES = new Set([
  'queued',
  'serverQueued',
  'initializing',
  'retrieving',
  'converting',
  'downloading',
  'waiting',
]);

function bytes(value) {
  if (!Number.isFinite(value) || value < 0) return null;
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${(value / 1024 ** 3).toFixed(2)} GB`;
}

export function downloadProgress(job) {
  const known = Number.isFinite(job.totalBytes) && job.totalBytes > 0;
  const received = Math.max(0, job.bytes || 0);
  const percent = known ? Math.min(100, Math.floor((received * 100) / job.totalBytes)) : null;
  const speed = job.status === 'downloading' && job.speed > 0 ? job.speed : null;
  const eta = known && speed && received < job.totalBytes ? Math.ceil((job.totalBytes - received) / speed) : null;
  const transfer = known
    ? `${bytes(received)} / ${bytes(job.totalBytes)}`
    : received > 0
    ? `${bytes(received)} downloaded`
    : null;
  const stats = [
    transfer,
    speed ? `${bytes(speed)}/s` : null,
    eta ? (eta < 60 ? `${eta}s left` : `${Math.ceil(eta / 60)} min left`) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return { percent, stats };
}

export default function DownloadManagerModal({
  visible,
  jobs,
  concurrency,
  error,
  onClose,
  onLimit,
  onCommand,
  onOpen,
  onClear,
}) {
  const button = (label, onPress, disabled = false, tone = 'default') => (
    <Pressable
      key={label}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        tone === 'primary' && styles.buttonPrimary,
        tone === 'danger' && styles.buttonDanger,
        disabled && styles.disabled,
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          tone === 'primary' && styles.buttonPrimaryText,
          tone === 'danger' && styles.buttonDangerText,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );

  const activeCount = jobs.filter((job) => ACTIVE_STATUSES.has(job.status)).length;
  const pausedCount = jobs.filter((job) => job.status === 'paused').length;

  return (
    <Modal visible={visible} onRequestClose={onClose} animationType="slide" presentationStyle="fullScreen">
      <SafeAreaView style={styles.screen}>
        <View style={styles.header}>
          <View>
            <Text style={styles.kicker}>TONEDROP BACKGROUND ENGINE</Text>
            <Text style={styles.title}>Downloads</Text>
          </View>
          {button('Close', onClose)}
        </View>

        <View style={styles.settings}>
          <Text style={styles.body}>Concurrent transfers</Text>
          <View style={styles.stepper}>
            {button('−', () => onLimit(concurrency - 1), concurrency <= 1)}
            <Text style={styles.concurrencyValue}>{concurrency}</Text>
            {button('+', () => onLimit(concurrency + 1), concurrency >= 3)}
          </View>
        </View>

        {(activeCount > 0 || pausedCount > 0) && (
          <View style={styles.bulkBar}>
            <Text style={styles.muted}>
              {activeCount} active · {pausedCount} paused
            </Text>
            <View style={styles.bulkActions}>
              {activeCount > 0 &&
                button('Pause all', () => {
                  jobs.filter((j) => ACTIVE_STATUSES.has(j.status)).forEach((j) => onCommand(j.id, 'pause'));
                })}
              {pausedCount > 0 &&
                button(
                  'Resume all',
                  () => {
                    jobs.filter((j) => j.status === 'paused').forEach((j) => onCommand(j.id, 'resume'));
                  },
                  false,
                  'primary'
                )}
            </View>
          </View>
        )}

        {error ? <Text style={styles.errorBanner}>{error}</Text> : null}

        <FlatList
          data={jobs}
          keyExtractor={(job) => job.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>No background downloads yet</Text>
              <Text style={styles.muted}>
                Queued videos, audio tracks, and TikTok photo batches will continue here even when Tonedrop is minimized.
              </Text>
            </View>
          }
          renderItem={({ item: job }) => {
            const { percent, stats } = downloadProgress(job);
            const canPause = ACTIVE_STATUSES.has(job.status);
            const canCancel = canPause || ['verifying', 'saving', 'paused', 'failed'].includes(job.status);
            const statusColor =
              job.status === 'completed'
                ? '#30D158'
                : job.status === 'failed'
                ? '#FF6961'
                : job.status === 'cancelled'
                ? '#8E8E93'
                : '#EEA21A';

            return (
              <View style={styles.card}>
                <View style={styles.cardTopRow}>
                  {job.thumbnail ? (
                    <Image
                      source={{
                        uri: job.thumbnail,
                        headers: job.platform === 'TikTok' ? { Referer: 'https://www.tiktok.com/' } : undefined,
                      }}
                      style={styles.thumb}
                      resizeMode="cover"
                    />
                  ) : (
                    <View style={styles.thumbPlaceholder}>
                      <Text style={styles.thumbBadge}>{(job.ext || job.format || 'MEDIA').toUpperCase()}</Text>
                    </View>
                  )}
                  <View style={styles.cardMeta}>
                    <Text style={styles.mediaTitle} numberOfLines={2}>
                      {job.title}
                    </Text>
                    <Text style={styles.muted}>
                      {[job.platform, (job.ext || job.format || '').toUpperCase(), job.quality?.toUpperCase()]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>
                </View>

                <View style={styles.statusRow}>
                  <Text style={[styles.statusText, { color: statusColor }]}>{LABELS[job.status] || 'Download'}</Text>
                  {percent !== null && <Text style={styles.percent}>{percent}%</Text>}
                </View>

                {(percent !== null || canPause) && (
                  <View
                    accessible
                    accessibilityRole="progressbar"
                    accessibilityValue={{ min: 0, max: 100, now: percent ?? 0 }}
                    style={styles.track}
                  >
                    <View
                      style={[
                        styles.fill,
                        job.status === 'completed' && styles.fillDone,
                        { width: `${percent !== null ? percent : 18}%` },
                      ]}
                    />
                  </View>
                )}

                {stats ? <Text style={styles.muted}>{stats}</Text> : null}
                {job.status === 'failed' && job.error ? <Text style={styles.error}>{job.error}</Text> : null}
                {job.warning ? <Text style={styles.muted}>{job.warning}</Text> : null}

                <View style={styles.actions}>
                  {canPause && button('Pause', () => onCommand(job.id, 'pause'))}
                  {job.status === 'paused' && button('Resume', () => onCommand(job.id, 'resume'), false, 'primary')}
                  {['failed', 'cancelled'].includes(job.status) &&
                    button('Retry', () => onCommand(job.id, 'retry'), false, 'primary')}
                  {canCancel && button('Cancel', () => onCommand(job.id, 'cancel'), false, 'danger')}
                  {['failed', 'cancelled'].includes(job.status) &&
                    button('Dismiss', () => onCommand(job.id, 'dismiss'))}
                  {job.status === 'completed' && button('Open File', () => onOpen(job), false, 'primary')}
                  {job.status === 'completed' &&
                    button('Delete', () => onCommand(job.id, 'dismiss'), false, 'danger')}
                </View>
              </View>
            );
          }}
        />

        {jobs.some((job) => ['completed', 'cancelled', 'failed'].includes(job.status)) && (
          <View style={styles.footer}>{button('Clear finished', onClear)}</View>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#0E0E10' },
  header: { padding: 18, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  kicker: { color: '#EEA21A', fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  title: { color: '#F5F5F7', fontSize: 24, fontWeight: '800', marginTop: 2 },
  settings: { paddingHorizontal: 18, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  concurrencyValue: { color: '#EEA21A', fontSize: 15, fontWeight: '800', minWidth: 18, textAlign: 'center' },
  bulkBar: {
    marginHorizontal: 18,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    backgroundColor: '#17171B',
    borderWidth: 1,
    borderColor: '#2C2C30',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  bulkActions: { flexDirection: 'row', gap: 6 },
  list: { padding: 18, paddingTop: 6, gap: 12 },
  emptyBox: { padding: 24, borderRadius: 18, backgroundColor: '#17171B', borderWidth: 1, borderColor: '#2C2C30', gap: 6 },
  emptyTitle: { color: '#F5F5F7', fontSize: 16, fontWeight: '700' },
  card: { padding: 14, gap: 8, borderRadius: 18, backgroundColor: '#17171B', borderWidth: 1, borderColor: '#2C2C30' },
  cardTopRow: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  thumb: { width: 48, height: 48, borderRadius: 12, backgroundColor: '#252528' },
  thumbPlaceholder: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: '#252528',
    borderWidth: 1,
    borderColor: 'rgba(238, 162, 26, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbBadge: { color: '#EEA21A', fontSize: 10, fontWeight: '900' },
  cardMeta: { flex: 1, minWidth: 0, gap: 3 },
  mediaTitle: { color: '#F5F5F7', fontSize: 15, fontWeight: '700' },
  body: { color: '#F5F5F7', fontSize: 13, fontWeight: '600' },
  statusText: { fontSize: 13, fontWeight: '700' },
  muted: { color: '#A4A4AA', fontSize: 12 },
  percent: { color: '#EEA21A', fontWeight: '800', fontVariant: ['tabular-nums'] },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  track: { height: 6, backgroundColor: '#2C2C30', borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6, backgroundColor: '#EEA21A' },
  fillDone: { backgroundColor: '#30D158' },
  errorBanner: { color: '#FF8A82', fontSize: 13, paddingHorizontal: 18, paddingBottom: 8 },
  error: { color: '#FF8A82', fontSize: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  button: { minHeight: 38, justifyContent: 'center', borderRadius: 10, paddingHorizontal: 12, backgroundColor: '#252528' },
  buttonPrimary: { backgroundColor: '#EEA21A' },
  buttonDanger: { backgroundColor: 'rgba(255, 69, 58, 0.14)' },
  buttonText: { color: '#FFBC52', fontWeight: '700', fontSize: 13 },
  buttonPrimaryText: { color: '#121214', fontWeight: '800' },
  buttonDangerText: { color: '#FF6961' },
  disabled: { opacity: 0.35 },
  footer: { padding: 12, alignItems: 'center' },
});
