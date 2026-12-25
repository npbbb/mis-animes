// Revisor de episodios nuevos para Anime Log (lo ejecuta GitHub cada 10 minutos).
// 1. Lee en Firestore quién tiene los avisos activados (colección "avisos").
// 2. Mira en su lista qué animes está viendo que sigan en emisión.
// 3. Pregunta a AniList qué episodios de esos animes han salido en las últimas horas.
// 4. Manda un aviso por cada episodio nuevo (una sola vez) a cada aparato apuntado.
import admin from "firebase-admin";
import webpush from "web-push";

const VENTANA = 6 * 3600;           // segundos hacia atrás que se miran (por si GitHub se retrasa)
const MAX_ENVIADOS = 150;           // cuántos avisos ya enviados se recuerdan por persona

let db;

// Claves para firmar los avisos: se crean solas la primera vez (la privada solo la ve este revisor)
async function clavesVapid() {
  const ref = db.doc("config/vapid");
  const snap = await ref.get();
  if (snap.exists && snap.data().privateKey) return snap.data();
  const k = webpush.generateVAPIDKeys();
  await ref.set(k);
  await db.doc("config/publico").set({ vapid: k.publicKey });
  console.log("Claves de los avisos creadas.");
  return k;
}

export function animesParaAvisar(animes) {
  return (animes || []).filter(a => a && a.anilistId && a.estado === "viendo" && a.enEmision !== false && a.emisionManual !== "terminado");
}

export async function episodiosSalidos(ids, ahora, pedir = fetch) {
  const salidos = [];
  for (let i = 0; i < ids.length; i += 50) {
    const lote = ids.slice(i, i + 50);
    const query = `query ($ids: [Int], $desde: Int, $hasta: Int) { Page(perPage: 50) { airingSchedules(mediaId_in: $ids, airingAt_greater: $desde, airingAt_lesser: $hasta, sort: TIME) { mediaId episode airingAt media { coverImage { medium } } } } }`;
    const r = await pedir("https://graphql.anilist.co", {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables: { ids: lote, desde: ahora - VENTANA, hasta: ahora + 30 } })
    });
    if (!r.ok) throw new Error("AniList respondió " + r.status);
    const j = await r.json();
    salidos.push(...(((j.data || {}).Page || {}).airingSchedules || []));
  }
  return salidos;
}

async function main() {
  if (!process.env.FIREBASE_CUENTA) { console.log("Falta el secreto FIREBASE_CUENTA: los avisos no se pueden mandar todavía."); return; }
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_CUENTA)) });
  db = admin.firestore();
  const vapid = await clavesVapid();
  webpush.setVapidDetails("https://www.npardob.eu", vapid.publicKey, vapid.privateKey);
  const personas = await db.collection("avisos").get();
  if (personas.empty) { console.log("Nadie tiene los avisos activados."); return; }
  const ahora = Math.floor(Date.now() / 1000);
  for (const p of personas.docs) {
    const datos = p.data(), aparatos = datos.aparatos || {};
    if (!Object.keys(aparatos).length) continue;
    const lista = await db.doc(`usuarios/${p.id}/datos/lista`).get();
    const viendo = animesParaAvisar(lista.exists ? lista.data().animes : []);
    if (!viendo.length) continue;
    const porId = new Map(viendo.map(a => [a.anilistId, a]));
    let salidos;
    try { salidos = await episodiosSalidos([...porId.keys()], ahora); }
    catch (e) { console.log("No se pudo consultar AniList:", e.message); continue; }
    const enviados = new Set(datos.enviados || []);
    const nuevos = salidos.filter(s => !enviados.has(`${s.mediaId}-${s.episode}`) && s.airingAt <= ahora + 30);
    const quitar = [];
    for (const s of nuevos) {
      const a = porId.get(s.mediaId);
      const aviso = JSON.stringify({
        titulo: "📺 ¡Episodio nuevo!",
        cuerpo: `${a.nombre} · el episodio ${s.episode} ya ha salido`,
        imagen: (s.media && s.media.coverImage && s.media.coverImage.medium) || a.imagen || "/icon-192.png",
        tag: `ep-${s.mediaId}-${s.episode}`, url: "/"
      });
      for (const [id, ap] of Object.entries(aparatos)) {
        try { await webpush.sendNotification(ap.sub, aviso, { TTL: 6 * 3600 }); }
        catch (e) {
          if (e.statusCode === 404 || e.statusCode === 410) quitar.push(id);   // ese aparato ya no acepta avisos
          else console.log("Fallo al avisar:", e.statusCode || e.message);
        }
      }
      enviados.add(`${s.mediaId}-${s.episode}`);
      console.log(`Aviso: ${a.nombre} ep. ${s.episode}`);
    }
    const cambios = {};
    if (nuevos.length) cambios.enviados = [...enviados].slice(-MAX_ENVIADOS);
    [...new Set(quitar)].forEach(id => { cambios[`aparatos.${id}`] = admin.firestore.FieldValue.delete(); });
    if (Object.keys(cambios).length) await p.ref.update(cambios);
  }
}

if (process.argv[1] && process.argv[1].endsWith("avisos.mjs")) main().catch(e => { console.error(e); process.exit(1); });
