/* ==========================================================================
   Keibstream Server — Real DLNA / UPnP Smart TV Discovery & SOAP Casting
   - Discovers Smart TVs via SSDP M-SEARCH (239.255.255.250:1900)
   - Sends AVTransport SetAVTransportURI + Play / Pause / Stop / Seek / Volume
   - Exposes UPnP MediaServer XML descriptors for native Smart TV browsing
   ========================================================================== */

const dgram = require('node:dgram');
const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');
const crypto = require('node:crypto');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;

const discoveredMap = new Map();

function xmlEscape(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fetchXml(targetUrl) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.get(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        timeout: 3500
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }
    );
    req.on('timeout', () => req.destroy(new Error('XML fetch timeout')));
    req.on('error', reject);
  });
}

function extractTag(xml, tagName) {
  const m = xml.match(new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i'));
  return m ? m[1].trim() : '';
}

function parseRendererDescriptor(locationUrl, xml) {
  const friendlyName = extractTag(xml, 'friendlyName') || 'Smart TV DLNA';
  const manufacturer = extractTag(xml, 'manufacturer') || 'UPnP';
  const modelName = extractTag(xml, 'modelName') || '';
  const udn = extractTag(xml, 'UDN') || locationUrl;

  const services = xml.match(/<service>[\s\S]*?<\/service>/gi) || [];
  let avTransportControlUrl = '';
  let renderingControlUrl = '';
  const base = new URL(locationUrl);

  for (const svc of services) {
    const type = extractTag(svc, 'serviceType');
    const ctrl = extractTag(svc, 'controlURL');
    if (!ctrl) continue;
    const urlBase = extractTag(xml, 'URLBase');
    const absCtrl = new URL(ctrl, urlBase || locationUrl).toString();
    if (/AVTransport/i.test(type)) avTransportControlUrl = absCtrl;
    if (/RenderingControl/i.test(type)) renderingControlUrl = absCtrl;
  }

  if (!avTransportControlUrl) return null;

  return {
    id: 'dlna-' + crypto.createHash('sha1').update(udn).digest('hex').slice(0, 12),
    name: friendlyName,
    manufacturer,
    modelName,
    host: base.hostname,
    location: locationUrl,
    avTransportControlUrl,
    renderingControlUrl,
    lastSeen: Date.now()
  };
}

function discoverDlnaDevices(timeoutMs = 2600) {
  return new Promise((resolve) => {
    const locations = new Set();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    const targets = [
      'urn:schemas-upnp-org:device:MediaRenderer:1',
      'urn:schemas-upnp-org:service:AVTransport:1'
    ];

    socket.on('message', (msg) => {
      const text = msg.toString('utf8');
      const locMatch = text.match(/^LOCATION:\s*(.+)$/im);
      if (locMatch) locations.add(locMatch[1].trim());
    });

    socket.on('error', () => {
      try { socket.close(); } catch { /* noop */ }
      resolve(Array.from(discoveredMap.values()));
    });

    socket.bind(0, () => {
      try { socket.setBroadcast(true); } catch { /* noop */ }
      for (const st of targets) {
        const packet = Buffer.from([
          'M-SEARCH * HTTP/1.1',
          `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
          'MAN: "ssdp:discover"',
          'MX: 2',
          `ST: ${st}`,
          '', ''
        ].join('\r\n'));
        socket.send(packet, 0, packet.length, SSDP_PORT, SSDP_ADDR, () => {});
      }

      setTimeout(async () => {
        try { socket.close(); } catch { /* noop */ }
        await Promise.all(
          Array.from(locations).map(async (loc) => {
            try {
              const xml = await fetchXml(loc);
              const dev = parseRendererDescriptor(loc, xml);
              if (dev) discoveredMap.set(dev.id, dev);
            } catch {
              // ignore non-renderer UPnP devices
            }
          })
        );
        resolve(Array.from(discoveredMap.values()));
      }, timeoutMs);
    });
  });
}

/**
 * Ajoute une TV à partir de l'adresse de sa description UPnP
 * (utile quand la découverte multicast est bloquée : Docker Desktop, VLAN, Wi-Fi invité).
 * Accepte "http://192.168.1.20:9197/dmr" ou simplement "192.168.1.20" (ports courants testés).
 */
async function addDeviceByLocation(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('Adresse de la TV requise');
  const candidates = [];
  if (/^https?:\/\//i.test(raw)) candidates.push(raw);
  else {
    const host = raw.replace(/\/.*$/, '');
    if (!/^[\w.-]+(:\d+)?$/.test(host)) throw new Error('Adresse invalide');
    if (host.includes(':')) candidates.push(`http://${host}/`);
    // Ports usuels : Samsung 9197/7676, LG 1150/2870, Sony 52323, Philips 49153, Kodi 1252, Freebox 52424
    for (const p of [9197, 7676, 1150, 2870, 52323, 49153, 1252, 52424, 8060]) {
      for (const suffix of ['/dmr', '/description.xml', '/rootDesc.xml', '/']) candidates.push(`http://${host}:${p}${suffix}`);
    }
  }
  // Toutes les adresses sont testées en parallèle : la première description valide l'emporte
  try {
    const dev = await Promise.any(candidates.map(async (loc) => {
      const xml = await fetchXml(loc);
      const parsed = parseRendererDescriptor(loc, xml);
      if (!parsed) throw new Error('pas un lecteur');
      return parsed;
    }));
    dev.manual = true;
    discoveredMap.set(dev.id, dev);
    return dev;
  } catch { /* aucune adresse valide */ }
  throw new Error('Aucun lecteur DLNA trouvé à cette adresse (TV allumée ? « Partage de contenu » activé ?)');
}

function sendSoap(controlUrl, serviceType, action, bodyInnerXml) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(controlUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const envelope = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:${action} xmlns:u="${serviceType}">
      ${bodyInnerXml}
    </u:${action}>
  </s:Body>
</s:Envelope>`;

    const req = lib.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset="utf-8"',
          'Content-Length': Buffer.byteLength(envelope),
          SOAPACTION: `"${serviceType}#${action}"`
        },
        timeout: 5000
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 200 && res.statusCode < 300) resolve({ status: res.statusCode, body: text });
          else {
            const code = extractTag(text, 'errorCode');
            const desc = extractTag(text, 'errorDescription');
            reject(new Error(`La TV a refusé la commande ${action} (HTTP ${res.statusCode}${code ? `, erreur UPnP ${code}` : ''}${desc ? ` : ${desc}` : ''})`));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('La TV ne répond pas (délai dépassé)')));
    req.on('error', reject);
    req.write(envelope);
    req.end();
  });
}

async function castUrlToDlna(deviceId, { url, title = 'Keibstream', mimeType = 'video/mp4' }) {
  const dev = discoveredMap.get(deviceId);
  if (!dev) throw new Error('Téléviseur DLNA non trouvé — relancez un scan');

  const didl = `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">
    <item id="0" parentID="-1" restricted="1">
      <dc:title>${xmlEscape(title)}</dc:title>
      <upnp:class>object.item.videoItem.movie</upnp:class>
      <res protocolInfo="http-get:*:${mimeType}:*">${xmlEscape(url)}</res>
    </item>
  </DIDL-Lite>`;

  const avt = 'urn:schemas-upnp-org:service:AVTransport:1';
  await sendSoap(
    dev.avTransportControlUrl,
    avt,
    'SetAVTransportURI',
    `<InstanceID>0</InstanceID><CurrentURI>${xmlEscape(url)}</CurrentURI><CurrentURIMetaData>${xmlEscape(didl)}</CurrentURIMetaData>`
  );
  try {
    await sendSoap(dev.avTransportControlUrl, avt, 'Play', '<InstanceID>0</InstanceID><Speed>1</Speed>');
  } catch {
    // Certaines TV (Samsung, LG) refusent Play tant que le média n'est pas chargé : on réessaie
    await new Promise((r) => setTimeout(r, 800));
    await sendSoap(dev.avTransportControlUrl, avt, 'Play', '<InstanceID>0</InstanceID><Speed>1</Speed>');
  }
  return { ok: true, device: dev.name };
}

async function controlDlnaDevice(deviceId, action, value) {
  const dev = discoveredMap.get(deviceId);
  if (!dev) throw new Error('Téléviseur DLNA non trouvé');
  const avt = 'urn:schemas-upnp-org:service:AVTransport:1';
  const rc = 'urn:schemas-upnp-org:service:RenderingControl:1';

  switch (action) {
    case 'play':
      return sendSoap(dev.avTransportControlUrl, avt, 'Play', '<InstanceID>0</InstanceID><Speed>1</Speed>');
    case 'pause':
      return sendSoap(dev.avTransportControlUrl, avt, 'Pause', '<InstanceID>0</InstanceID>');
    case 'stop':
      return sendSoap(dev.avTransportControlUrl, avt, 'Stop', '<InstanceID>0</InstanceID>');
    case 'seek': {
      // Accepte des secondes (125) ou un horodatage (00:02:05)
      let target = String(value ?? '0');
      if (/^\d+(\.\d+)?$/.test(target)) {
        const t = Math.floor(Number(target));
        target = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60].map((n) => String(n).padStart(2, '0')).join(':');
      }
      if (!/^\d{1,2}:\d{2}:\d{2}$/.test(target)) throw new Error('Position de lecture invalide');
      return sendSoap(dev.avTransportControlUrl, avt, 'Seek', `<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>${target}</Target>`);
    }
    case 'volume':
      if (!dev.renderingControlUrl) return { ok: false };
      return sendSoap(dev.renderingControlUrl, rc, 'SetVolume', `<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>${Math.round(Math.min(100, Math.max(0, Number(value) || 50)))}</DesiredVolume>`);
    default:
      throw new Error('Action DLNA inconnue : ' + action);
  }
}

/* --- Serveur multimédia UPnP intégré (les Smart TV parcourent Keibstream nativement) --- */
const MIME_BY_EXT = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.avi': 'video/x-msvideo', '.ts': 'video/mp2t', '.m2ts': 'video/mp2t',
  '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg', '.wmv': 'video/x-ms-wmv', '.flv': 'video/x-flv', '.ogv': 'video/ogg'
};

function mimeForItem(item) {
  return MIME_BY_EXT[(item.ext || '').toLowerCase()] || 'video/mp4';
}

function buildMediaServerDeviceXml(serverUuid, baseUrl, friendlyName = 'Keibstream') {
  return `<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <URLBase>${xmlEscape(baseUrl)}</URLBase>
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>
    <friendlyName>${xmlEscape(friendlyName)}</friendlyName>
    <manufacturer>Keibstream</manufacturer>
    <modelName>Keibstream Cinema OS</modelName>
    <modelNumber>4.0</modelNumber>
    <UDN>uuid:${xmlEscape(serverUuid)}</UDN>
    <presentationURL>${xmlEscape(baseUrl)}/</presentationURL>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:ContentDirectory</serviceId>
        <SCPDURL>/dlna/cds.xml</SCPDURL>
        <controlURL>/dlna/cds/control</controlURL>
        <eventSubURL>/dlna/cds/event</eventSubURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:ConnectionManager</serviceId>
        <SCPDURL>/dlna/cm.xml</SCPDURL>
        <controlURL>/dlna/cm/control</controlURL>
        <eventSubURL>/dlna/cm/event</eventSubURL>
      </service>
    </serviceList>
  </device>
</root>`;
}

function scpdXml(actions) {
  return `<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <actionList>${actions.map((a) => `<action><name>${a}</name></action>`).join('')}</actionList>
  <serviceStateTable/>
</scpd>`;
}

const CDS_SCPD_XML = scpdXml(['Browse', 'GetSystemUpdateID', 'GetSearchCapabilities', 'GetSortCapabilities']);
const CM_SCPD_XML = scpdXml(['GetProtocolInfo', 'GetCurrentConnectionIDs', 'GetCurrentConnectionInfo']);

function soapEnvelope(inner) {
  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>${inner}</s:Body>
</s:Envelope>`;
}

/**
 * Réponse ContentDirectory:Browse.
 * Arborescence : 0 (racine) -> "films", "series" -> séries -> épisodes.
 * @param {Array} items éléments de bibliothèque
 * @param {Function} urlFor (item, kind) => URL absolue (stream | poster)
 */
function buildContentDirectoryBrowseResponse(items, urlFor, requestXml = '') {
  const objectId = extractTag(requestXml, 'ObjectID') || '0';
  const browseFlag = extractTag(requestXml, 'BrowseFlag') || 'BrowseDirectChildren';
  const start = Math.max(0, Number(extractTag(requestXml, 'StartingIndex')) || 0);
  const count = Math.max(0, Number(extractTag(requestXml, 'RequestedCount')) || 0);

  const movies = items.filter((i) => !i.series);
  const seriesMap = new Map();
  for (const i of items.filter((x) => x.series)) {
    if (!seriesMap.has(i.series)) seriesMap.set(i.series, []);
    seriesMap.get(i.series).push(i);
  }
  const seriesId = (name) => 'series-' + crypto.createHash('sha1').update(name).digest('hex').slice(0, 10);

  const container = (id, parentId, title, childCount) =>
    `<container id="${xmlEscape(id)}" parentID="${xmlEscape(parentId)}" restricted="1" childCount="${childCount}"><dc:title>${xmlEscape(title)}</dc:title><upnp:class>object.container.storageFolder</upnp:class></container>`;

  const itemXml = (item, parentId) => {
    const poster = item.posterPath ? `<upnp:albumArtURI>${xmlEscape(urlFor(item, 'poster'))}</upnp:albumArtURI>` : '';
    return `<item id="${xmlEscape(item.id)}" parentID="${xmlEscape(parentId)}" restricted="1"><dc:title>${xmlEscape(item.title)}</dc:title>${item.year ? `<dc:date>${item.year}-01-01</dc:date>` : ''}<upnp:class>object.item.videoItem${item.series ? '' : '.movie'}</upnp:class>${poster}<res size="${item.fileSize || 0}" protocolInfo="http-get:*:${mimeForItem(item)}:*">${xmlEscape(urlFor(item, 'stream'))}</res></item>`;
  };

  let entries = [];
  let selfEntry = null;
  if (objectId === '0') {
    selfEntry = `<container id="0" parentID="-1" restricted="1" childCount="2"><dc:title>Keibstream</dc:title><upnp:class>object.container</upnp:class></container>`;
    entries = [container('films', '0', 'Films', movies.length), container('series', '0', 'Séries', seriesMap.size)];
  } else if (objectId === 'films') {
    selfEntry = container('films', '0', 'Films', movies.length);
    entries = movies.sort((a, b) => a.title.localeCompare(b.title, 'fr')).map((i) => itemXml(i, 'films'));
  } else if (objectId === 'series') {
    selfEntry = container('series', '0', 'Séries', seriesMap.size);
    entries = [...seriesMap.entries()].sort((a, b) => a[0].localeCompare(b[0], 'fr')).map(([name, eps]) => container(seriesId(name), 'series', name, eps.length));
  } else if (objectId.startsWith('series-')) {
    const found = [...seriesMap.entries()].find(([name]) => seriesId(name) === objectId);
    if (found) {
      selfEntry = container(objectId, 'series', found[0], found[1].length);
      entries = found[1]
        .sort((a, b) => (a.season - b.season) || (a.episode - b.episode))
        .map((i) => itemXml(i, objectId));
    }
  } else {
    const item = items.find((i) => i.id === objectId);
    if (item) selfEntry = itemXml(item, item.series ? seriesId(item.series) : 'films');
  }

  let list;
  let total;
  if (browseFlag === 'BrowseMetadata') {
    list = selfEntry ? [selfEntry] : [];
    total = list.length;
  } else {
    total = entries.length;
    list = entries.slice(start, count ? start + count : undefined);
  }

  const didl = `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">${list.join('')}</DIDL-Lite>`;
  return soapEnvelope(`<u:BrowseResponse xmlns:u="urn:schemas-upnp-org:service:ContentDirectory:1"><Result>${xmlEscape(didl)}</Result><NumberReturned>${list.length}</NumberReturned><TotalMatches>${total}</TotalMatches><UpdateID>1</UpdateID></u:BrowseResponse>`);
}

function buildSimpleSoapResponse(service, action, inner = '') {
  return soapEnvelope(`<u:${action}Response xmlns:u="urn:schemas-upnp-org:service:${service}:1">${inner}</u:${action}Response>`);
}

/* --- Annonce SSDP : répond aux recherches M-SEARCH des TV et s'annonce (NOTIFY) --- */
let ssdpSocket = null;
let notifyTimer = null;

function startSsdpAnnouncer({ uuid, getLocation }) {
  if (ssdpSocket) return;
  const types = [
    'upnp:rootdevice',
    `uuid:${uuid}`,
    'urn:schemas-upnp-org:device:MediaServer:1',
    'urn:schemas-upnp-org:service:ContentDirectory:1',
    'urn:schemas-upnp-org:service:ConnectionManager:1'
  ];
  const usn = (st) => (st === `uuid:${uuid}` ? st : `uuid:${uuid}::${st}`);
  const server = `Node.js/${process.versions.node} UPnP/1.0 Keibstream/4.0`;

  try {
    ssdpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  } catch {
    ssdpSocket = null;
    return;
  }

  ssdpSocket.on('error', () => {
    try { ssdpSocket.close(); } catch { /* noop */ }
    ssdpSocket = null;
    clearInterval(notifyTimer);
  });

  ssdpSocket.on('message', (msg, rinfo) => {
    const text = msg.toString('utf8');
    if (!/^M-SEARCH/i.test(text)) return;
    const stMatch = text.match(/^ST:\s*(.+)$/im);
    if (!stMatch) return;
    const st = stMatch[1].trim();
    const matches = st === 'ssdp:all' ? types : types.filter((t) => t === st);
    const location = getLocation(rinfo.address);
    for (const t of matches) {
      const resp = Buffer.from([
        'HTTP/1.1 200 OK',
        'CACHE-CONTROL: max-age=1800',
        'EXT:',
        `LOCATION: ${location}`,
        `SERVER: ${server}`,
        `ST: ${t}`,
        `USN: ${usn(t)}`,
        '', ''
      ].join('\r\n'));
      ssdpSocket.send(resp, 0, resp.length, rinfo.port, rinfo.address, () => {});
    }
  });

  const notify = (nts) => {
    if (!ssdpSocket) return;
    const location = getLocation();
    for (const t of types) {
      const packet = Buffer.from([
        'NOTIFY * HTTP/1.1',
        `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
        'CACHE-CONTROL: max-age=1800',
        `LOCATION: ${location}`,
        `NT: ${t}`,
        `NTS: ${nts}`,
        `SERVER: ${server}`,
        `USN: ${usn(t)}`,
        '', ''
      ].join('\r\n'));
      ssdpSocket.send(packet, 0, packet.length, SSDP_PORT, SSDP_ADDR, () => {});
    }
  };

  ssdpSocket.bind(SSDP_PORT, () => {
    try {
      ssdpSocket.addMembership(SSDP_ADDR);
      ssdpSocket.setMulticastTTL(4);
    } catch { /* interface sans multicast */ }
    notify('ssdp:alive');
    notifyTimer = setInterval(() => notify('ssdp:alive'), 15 * 60 * 1000);
    notifyTimer.unref();
  });
}

function stopSsdpAnnouncer() {
  clearInterval(notifyTimer);
  if (ssdpSocket) {
    try { ssdpSocket.close(); } catch { /* noop */ }
    ssdpSocket = null;
  }
}

function getCachedDevices() {
  return Array.from(discoveredMap.values());
}

module.exports = {
  xmlEscape,
  discoverDlnaDevices,
  addDeviceByLocation,
  getCachedDevices,
  castUrlToDlna,
  controlDlnaDevice,
  mimeForItem,
  buildMediaServerDeviceXml,
  buildContentDirectoryBrowseResponse,
  buildSimpleSoapResponse,
  CDS_SCPD_XML,
  CM_SCPD_XML,
  startSsdpAnnouncer,
  stopSsdpAnnouncer
};
