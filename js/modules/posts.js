// ./js/modules/posts.js (optimizado, paginación + realtime para nuevos posts)

import {
  db,
  collection,
  addDoc,
  query,
  orderBy,
  onSnapshot,
  serverTimestamp,
  limit,
  startAfter,
  getDocs,
  doc,
  where
} from '../firebase/config.js';

import { encryptMessage, decryptMessage } from './encryption.js';
import { handleVote, updateButtonStates } from './votes.js';
import { setupCommentForm } from './comments.js';
import { formatSmartDate, formatFullDateTime, getElement, showAlert } from './utils.js';

// -------------------------
// Config
// -------------------------
const PAGE_SIZE = 10;

let lastVisible = null;
let loading = false;
let currentFilterTag = 'all';
let tagsSet = new Set();
let realtimeUnsubscribe = null;

// -------------------------
// Public: submitPost
// -------------------------
export async function submitPost(messageInput, age, gender, tags) {
  const message = messageInput.value.trim();
  if (!message) throw new Error('Por favor escribe un mensaje antes de publicar.');

  const encryptedMessage = encryptMessage(message);

  try {
    await addDoc(collection(db, 'mensajes'), {
      texto: encryptedMessage,
      edad: age || null,
      sexo: gender,
      tags,
      likes: 0,
      dislikes: 0,
      timestamp: serverTimestamp(),
      commentCount: 0
    });

    // limpiamos inputs (UI)
    messageInput.value = '';
    const tagsInput = getElement('#tags');
    if (tagsInput) tagsInput.value = '';

  } catch (err) {
    console.error('Error al publicar:', err);
    showAlert(`Error al publicar: ${err.message}`, 'error');
    throw err;
  }
}

// -------------------------
// Public: loadPosts (inicial / load more)
// -------------------------
export async function loadPosts(loadMore = false, filterTag = 'all') {
  // Si cambiamos filtro, reiniciamos todo
  if (!loadMore) {
    getElement('#posts').innerHTML = '';
    lastVisible = null;
    tagsSet = new Set();
    currentFilterTag = filterTag;
  }

  if (loading) return;
  loading = true;

  try {
    const base = collection(db, 'mensajes');

    // Construir constraints de forma dinámica para NO pasar undefined a query()
    const constraints = [];
    if (filterTag !== 'all') {
      constraints.push(where('tags', 'array-contains', filterTag));
    }
    constraints.push(orderBy('timestamp', 'desc'));
    if (lastVisible) constraints.push(startAfter(lastVisible));
    constraints.push(limit(PAGE_SIZE));

    const q = query(base, ...constraints);

    const snapshot = await getDocs(q);

    // Si no hay documentos en la página solicitada y es la primera carga -> limpiar y retornar
    if (snapshot.empty && !loadMore) {
      loading = false;
      // habilitar listener para nuevos posts aun si no hay datos
      enableRealtimeNewPosts(filterTag);
      return;
    }

    const container = getElement('#posts');
    if (!container) {
      console.warn('Contenedor #posts no encontrado');
      loading = false;
      return;
    }

    snapshot.forEach(docSnap => {
      // evitar duplicados por si el listener en realtime ya agregó el mismo post
      if (!document.getElementById('post-' + docSnap.id)) {
        renderPost(docSnap, container);
      }
      const data = docSnap.data();
      (data.tags || []).forEach(t => tagsSet.add(t));
    });

    // actualizar paginación
    lastVisible = snapshot.docs[snapshot.docs.length - 1] || lastVisible;

    // render de filtro de tags
    renderTagFilter();

    // encender listener realtime (solo para posts nuevos)
    enableRealtimeNewPosts(filterTag);

  } catch (err) {
    console.error('Error al cargar posts:', err);
    showAlert('Error al cargar publicaciones', 'error');
  } finally {
    loading = false;
  }
}

// -------------------------
// Realtime: escuchar SOLO nuevos posts (no paginación)
// -------------------------
function enableRealtimeNewPosts(filterTag = 'all') {
  // cerrar listener anterior si existía
  if (realtimeUnsubscribe) {
    try { realtimeUnsubscribe(); } catch (e) { /* noop */ }
    realtimeUnsubscribe = null;
  }

  const base = collection(db, 'mensajes');

  // escuchamos sólo el post más reciente para detectar adiciones
  const q = query(base, orderBy('timestamp', 'desc'), limit(1));

  realtimeUnsubscribe = onSnapshot(q, (snapshot) => {
    snapshot.docChanges().forEach(change => {
      if (change.type === 'added') {
        const docSnap = change.doc;
        const data = docSnap.data();

        // Si ya existe en el DOM lo ignoramos (evita duplicados)
        if (document.getElementById('post-' + docSnap.id)) return;

        // Si hay un filtro activo, respetarlo
        if (filterTag !== 'all' && !((data.tags || []).includes(filterTag))) return;

        const container = getElement('#posts');
        if (!container) return;

        // insertar al tope (nuevo)
        renderPost(docSnap, container, true);
      }
    });
  }, (err) => {
    console.error('Realtime posts listener error:', err);
    // no mostramos alerta constante por un listener; pero queda registrado en consola
  });
}

// -------------------------
// Render de post (agregar al DOM)
// -------------------------
function renderPost(docSnap, container, insertAtTop = false) {
  const data = docSnap.data();
  let decrypted = '';
  try {
    decrypted = decryptMessage(data.texto);
  } catch (e) {
    console.warn('Error desencriptando mensaje', docSnap.id, e);
    decrypted = '[Mensaje no disponible]';
  }

  const date = data.timestamp?.toDate?.() || new Date();

  const div = document.createElement('div');
  div.className = 'post';
  div.id = 'post-' + docSnap.id;

  div.innerHTML = `
    <div class="post-header">
      <div class="post-id-row">
        <span class="post-id-container">ID: ${docSnap.id}</span>
      </div>
      <div class="post-meta-row">
        <div class="post-meta-items">
          <span class="post-meta-item">Edad: ${data.edad || 'N/A'}</span>
          <span class="post-meta-item">Sexo: ${data.sexo}</span>
        </div>
        <span class="post-date" title="${formatFullDateTime(date)}">
          ${formatSmartDate(date)}
        </span>
      </div>
    </div>

    <div class="post-tags">
      ${(data.tags || []).map(t => `<span class="post-tag">${t}</span>`).join('')}
    </div>

    <div class="post-content">${decrypted}</div>

    <div class="post-footer">
      <div class="vote-buttons">
        <button class="like-btn" id="like-${docSnap.id}">
          <span class="icon">👍</span>
          <span class="count">${data.likes ?? 0}</span>
        </button>
        <button class="dislike-btn" id="dislike-${docSnap.id}">
          <span class="icon">👎</span>
          <span class="count">${data.dislikes ?? 0}</span>
        </button>
      </div>
    </div>

    <div class="comments-section">
      <div class="comments-header">
        <h4>Comentarios (<span id="comment-count-${docSnap.id}">${data.commentCount ?? 0}</span>)</h4>
        <button id="toggle-comments-${docSnap.id}" class="toggle-comments-btn">Mostrar comentarios</button>
      </div>
      <div id="comment-preview-${docSnap.id}" class="comment-preview">Cargando vista previa...</div>
      <div id="comments-${docSnap.id}" class="comments-container hidden"></div>
      <form id="comment-form-${docSnap.id}" class="comment-form hidden">
        <textarea id="comment-input-${docSnap.id}" placeholder="Escribe un comentario..." maxlength="500"></textarea>
        <button type="submit">Comentar</button>
      </form>
    </div>
  `;

  if (insertAtTop) {
    container.prepend(div);
  } else {
    container.appendChild(div);
  }

  // animación de entrada
  setTimeout(() => div.classList.add('post-visible'), 20);

  // configurar eventos del post
  setupPostListeners(docSnap.id);

  // cargar vista previa de comentario de forma asíncrona (no bloqueante)
  loadCommentPreview(docSnap.id).catch(err => {
    // fallos en preview no rompen el flujo
    console.debug('No se pudo cargar preview de comentario para', docSnap.id, err);
  });
}

// -------------------------
// Listeners por post (votos, comentarios)
// -------------------------
function setupPostListeners(postId) {
  const likeBtn = getElement(`#like-${postId}`);
  const dislikeBtn = getElement(`#dislike-${postId}`);

  if (likeBtn) {
    likeBtn.addEventListener('click', async () => {
      try {
        await handleVote('like', postId);
        updateButtonStates(postId);
      } catch (err) {
        console.error('Error al votar like:', err);
        showAlert('Error al registrar tu voto', 'error');
      }
    });
  }

  if (dislikeBtn) {
    dislikeBtn.addEventListener('click', async () => {
      try {
        await handleVote('dislike', postId);
        updateButtonStates(postId);
      } catch (err) {
        console.error('Error al votar dislike:', err);
        showAlert('Error al registrar tu voto', 'error');
      }
    });
  }

  updateButtonStates(postId);
  setupCommentForm(postId);
}

// -------------------------
// Cargar preview de comentario (primer comentario)
// -------------------------
import { getDocs as _getDocs, query as _query, orderBy as _orderBy, limit as _limit, collection as _collection } from '../firebase/config.js';

async function loadCommentPreview(postId) {
  try {
    // Usamos imports directos desde firebase/config ya disponibles en este módulo,
    // pero para evitar colisiones de nombres reimportamos helpers (alias arriba).
    const commentsRef = _collection(db, 'mensajes', postId, 'comentarios');
    const q = _query(commentsRef, _orderBy('timestamp', 'asc'), _limit(1));
    const snapshotPreview = await _getDocs(q);

    const previewContainer = document.getElementById(`comment-preview-${postId}`);
    if (!previewContainer) return;

    if (snapshotPreview.empty) {
      previewContainer.textContent = 'Sin comentarios aún.';
      return;
    }

    const firstComment = snapshotPreview.docs[0].data();
    const decrypted = (() => {
      try { return decryptMessage(firstComment.texto || ''); }
      catch (e) { return '[Comentario no disponible]'; }
    })();

    const previewText = decrypted.length > 100 ? decrypted.slice(0, 100) + '…' : decrypted;
    previewContainer.innerHTML = `<div class="comment-preview-text">"${previewText}"</div>`;

  } catch (err) {
    console.debug('Error cargando vista previa de comentario:', err);
    // No showAlert para no saturar al usuario
  }
}

// -------------------------
// Render filtro de tags
// -------------------------
function renderTagFilter() {
  const ul = getElement('#tag-list');
  if (!ul) return;
  ul.innerHTML = '';

  const allLi = document.createElement('li');
  allLi.textContent = 'Todos';
  allLi.classList.toggle('active', currentFilterTag === 'all');
  allLi.addEventListener('click', () => loadPosts(false, 'all'));
  ul.appendChild(allLi);

  Array.from(tagsSet).sort().forEach(tag => {
    const li = document.createElement('li');
    li.textContent = tag;
    li.classList.toggle('active', currentFilterTag === tag);
    li.addEventListener('click', () => loadPosts(false, tag));
    ul.appendChild(li);
  });
}

// -------------------------
// Scroll infinito (publico, usar desde app.js)
// -------------------------
export function handleScroll() {
  const { scrollTop, scrollHeight, clientHeight } = document.documentElement;
  if (scrollHeight - (scrollTop + clientHeight) < 600) {
    loadPosts(true, currentFilterTag);
  }
}

// -------------------------
// Cleanup (opcional): cerrar listener realtime (si requiere usarlo)
// -------------------------
export function cleanupPostsModule() {
  if (realtimeUnsubscribe) {
    try { realtimeUnsubscribe(); } catch (e) { /* noop */ }
    realtimeUnsubscribe = null;
  }
  lastVisible = null;
  tagsSet = new Set();
}
