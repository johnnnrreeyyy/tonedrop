import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'tonedrop:history:v1';
const MAX_ITEMS = 100;

export async function loadHistory() {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function addHistory(entry) {
  const current = await loadHistory();
  // Filter duplicate ID if exists, prepend new entry
  const filtered = current.filter((item) => item.id !== entry.id);
  const nextEntry = entry?.hiddenFromRecent ? entry : { ...entry, hiddenFromRecent: false };
  const list = [nextEntry, ...filtered].slice(0, MAX_ITEMS);
  await AsyncStorage.setItem(KEY, JSON.stringify(list));
  return list;
}

export async function hideRecentHistoryItem(id) {
  const current = await loadHistory();
  const list = current.map((item) => (item.id === id ? { ...item, hiddenFromRecent: true } : item));
  await AsyncStorage.setItem(KEY, JSON.stringify(list));
  return list;
}

export async function clearRecentHistory() {
  const current = await loadHistory();
  const list = current.map((item) => ({ ...item, hiddenFromRecent: true }));
  await AsyncStorage.setItem(KEY, JSON.stringify(list));
  return list;
}

export async function removeHistoryItem(id) {
  const current = await loadHistory();
  const list = current.filter((item) => item.id !== id);
  await AsyncStorage.setItem(KEY, JSON.stringify(list));
  return list;
}

export async function clearHistory() {
  await AsyncStorage.removeItem(KEY);
  return [];
}
