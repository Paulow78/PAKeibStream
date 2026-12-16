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
    const absCtrl = new URL(ctrl, base.origin).toString();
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
        port: parsed.port || 80,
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
          else reject(new Error(`TV DLNA SOAP HTTP ${res.statusCode}`));
        });
      }
    );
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
  await sendSoap(
    dev.avTransportControlUrl,
    avt,
    'Play',
    '<InstanceID>0</InstanceID><Speed>1</Speed>'
  );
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
    case 'seek':
      return sendSoap(dev.avTransportControlUrl, avt, 'Seek', `<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>${xmlEscape(value || '00:00:00')}</Target>`);
    case 'volume':
      if (!dev.renderingControlUrl) return { ok: false };
      return sendSoap(dev.renderingControlUrl, rc, 'SetVolume', `<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>${Math.round(Math.min(100, Math.max(0, Number(value) || 50)))}</DesiredVolume>`);
    default:
      throw new Error('Action DLNA inconnue : ' + action);
  }
}

/* --- Built-in UPnP MediaServer XML Descriptor (so Smart TVs can browse Keibstream natively) --- */
function buildMediaServerDeviceXml(serverUuid, baseUrl) {
  return `<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>
    <friendlyName>Keibstream NAS Media Server</friendlyName>
    <manufacturer>Keibstream</manufacturer>
    <modelName>Keibstream Cinema OS</modelName>
    <modelNumber>3.0</modelNumber>
    <UDN>uuid:${xmlEscape(serverUuid)}</UDN>
    <presentationURL>${xmlEscape(baseUrl)}</presentationURL>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:ContentDirectory</serviceId>
        <SCPDURL>/dlna/cds.xml</SCPDURL>
        <controlURL>/dlna/cds/control</controlURL>
        <eventSubURL>/dlna/cds/event</eventSubURL>
      </service>
    </serviceList>
  </device>
</root>`;
}

function buildContentDirectoryBrowseResponse(items, baseUrl) {
  const entries = items.map((item) => {
    const stream = `${baseUrl}${item.streamPath}`;
    return `<item id="${xmlEscape(item.id)}" parentID="0" restricted="1"><dc:title>${xmlEscape(item.title)}</dc:title><upnp:class>object.item.videoItem.movie</upnp:class><res size="${item.fileSize || 0}" protocolInfo="http-get:*:video/mp4:*">${xmlEscape(stream)}</res></item>`;
  }).join('');

  const didl = `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">${entries}</DIDL-Lite>`;

  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:BrowseResponse xmlns:u="urn:schemas-upnp-org:service:ContentDirectory:1">
      <Result>${xmlEscape(didl)}</Result>
      <NumberReturned>${items.length}</NumberReturned>
      <TotalMatches>${items.length}</TotalMatches>
      <UpdateID>1</UpdateID>
    </u:BrowseResponse>
  </s:Body>
</s:Envelope>`;
}

function getCachedDevices() {
  return Array.from(discoveredMap.values());
}

module.exports = {
  discoverDlnaDevices,
  getCachedDevices,
  castUrlToDlna,
  controlDlnaDevice,
  buildMediaServerDeviceXml,
  buildContentDirectoryBrowseResponse
};
