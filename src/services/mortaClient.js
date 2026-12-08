/**
 * Lightweight Morta REST API v1 client.
 * Handles Bearer auth, safe extraction of Morta Select values ({ name } / { label } / string),
 * and clean row normalization across API response shapes.
 */

export function unwrapCellValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim();
  }
  if (Array.isArray(value)) {
    return value.map(unwrapCellValue).filter(Boolean).join(', ');
  }
  if (typeof value === 'object') {
    if (value.name !== undefined) return String(value.name).trim();
    if (value.label !== undefined) return String(value.label).trim();
    if (value.value !== undefined) return String(value.value).trim();
  }
  return '';
}

export function normalizeRow(rawRow) {
  const id = rawRow.publicId || rawRow.id || rawRow.rowId || null;
  const sourceFields = rawRow.rowData || rawRow.data || rawRow.fields || rawRow;
  const fields = {};

  for (const [key, val] of Object.entries(sourceFields)) {
    if (['publicId', 'id', 'rowId', 'sortOrder', 'createdAt', 'updatedAt'].includes(key)) {
      continue;
    }
    fields[key] = unwrapCellValue(val);
  }

  return { id, fields, raw: rawRow };
}

export class MortaClient {
  constructor({ baseUrl, apiKey, fetchImpl = fetch, timeoutMs = 10000 }) {
    this.baseUrl = (baseUrl || 'https://api.morta.io/v1').replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async request(method, path, body = undefined) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
      const headers = {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: 'application/json',
      };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }

      const response = await this.fetchImpl(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const text = await response.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = { rawText: text };
      }

      if (!response.ok) {
        const error = new Error(
          `Morta API ${method} ${path} failed (${response.status}): ${JSON.stringify(json)}`
        );
        error.status = response.status;
        error.responseBody = json;
        throw error;
      }

      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  async getMe() {
    return this.request('GET', '/user/me');
  }

  /**
   * Fetches all rows from a Morta table.
   * Endpoint follows Morta REST API v1: GET /v1/table/{tableId}/row
   */
  async getTableRows(tableId) {
    if (!tableId) {
      throw new Error('getTableRows requires a non-empty tableId.');
    }
    const payload = await this.request('GET', `/table/${tableId}/row`);
    const list = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.rows)
          ? payload.rows
          : [];
    return list.map(normalizeRow);
  }

  /**
   * Inserts a new row into a Morta table.
   * Endpoint follows Morta REST API v1: POST /v1/table/{tableId}/row
   */
  async createTableRow(tableId, rowData) {
    if (!tableId) {
      throw new Error('createTableRow requires a non-empty tableId.');
    }
    return this.request('POST', `/table/${tableId}/row`, {
      rows: [{ rowData }],
    });
  }

  /**
   * Updates an existing row in a Morta table.
   * Endpoint follows Morta REST API v1: PUT /v1/table/{tableId}/row
   */
  async updateTableRow(tableId, rowId, rowData) {
    if (!tableId || !rowId) {
      throw new Error('updateTableRow requires tableId and rowId.');
    }
    return this.request('PUT', `/table/${tableId}/row`, {
      rows: [{ publicId: rowId, rowData }],
    });
  }
}
