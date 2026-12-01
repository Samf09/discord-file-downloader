(function (root) {
  const METADATA_FILENAME = 'discord-file-downloader.json';

  function validateMetadata(metadata, expectedChannelId) {
    if (metadata.version !== 1 || typeof metadata.channelId !== 'string' || !Array.isArray(metadata.attachmentIds) || metadata.attachmentIds.some(id => typeof id !== 'string' || !id)) {
      throw new Error('The ZIP has no valid attachment identity metadata. Select a ZIP created by this app.');
    }
    if (expectedChannelId && metadata.channelId !== expectedChannelId) {
      throw new Error('The selected ZIP belongs to a different channel. Choose a ZIP previously downloaded for this channel.');
    }
    return metadata;
  }

  function zip64EntryValues(view, extraStart, extraLength, compressedSize, uncompressedSize, localOffset) {
    let offset = extraStart;
    const extraEnd = extraStart + extraLength;
    while (offset + 4 <= extraEnd) {
      const fieldId = view.getUint16(offset, true);
      const fieldLength = view.getUint16(offset + 2, true);
      const fieldStart = offset + 4;
      if (fieldStart + fieldLength > extraEnd) break;
      if (fieldId === 0x0001) {
        let valueOffset = fieldStart;
        const readValue = () => {
          if (valueOffset + 8 > fieldStart + fieldLength) throw new Error('The ZIP identity metadata has invalid ZIP64 values.');
          const value = view.getBigUint64(valueOffset, true);
          valueOffset += 8;
          if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('The ZIP is too large to compare in this browser.');
          return Number(value);
        };
        if (uncompressedSize === 0xffffffff) uncompressedSize = readValue();
        if (compressedSize === 0xffffffff) compressedSize = readValue();
        if (localOffset === 0xffffffff) localOffset = readValue();
        return { compressedSize, uncompressedSize, localOffset };
      }
      offset = fieldStart + fieldLength;
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('The ZIP identity metadata has invalid ZIP64 values.');
    }
    return { compressedSize, uncompressedSize, localOffset };
  }

  function readMetadata(buffer, expectedChannelId) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const minimumEocdOffset = Math.max(0, bytes.length - 22 - 65535);
    let eocdOffset = -1;

    for (let offset = bytes.length - 22; offset >= minimumEocdOffset; offset--) {
      if (view.getUint32(offset, true) === 0x06054b50) {
        eocdOffset = offset;
        break;
      }
    }
    if (eocdOffset < 0) throw new Error('The selected file is not a readable ZIP archive.');

    let entryCount = view.getUint16(eocdOffset + 10, true);
    let centralDirectoryOffset = view.getUint32(eocdOffset + 16, true);
    if (entryCount === 0xffff || centralDirectoryOffset === 0xffffffff) {
      const locatorOffset = eocdOffset - 20;
      if (locatorOffset < 0 || view.getUint32(locatorOffset, true) !== 0x07064b50) {
        throw new Error('This ZIP uses an unsupported archive layout.');
      }
      const zip64Offset = Number(view.getBigUint64(locatorOffset + 8, true));
      if (!Number.isSafeInteger(zip64Offset) || view.getUint32(zip64Offset, true) !== 0x06064b50) {
        throw new Error('This ZIP uses an unsupported archive layout.');
      }
      const entries64 = view.getBigUint64(zip64Offset + 32, true);
      const directoryOffset64 = view.getBigUint64(zip64Offset + 48, true);
      if (entries64 > BigInt(Number.MAX_SAFE_INTEGER) || directoryOffset64 > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error('This ZIP is too large to compare in this browser.');
      }
      entryCount = Number(entries64);
      centralDirectoryOffset = Number(directoryOffset64);
    }

    const decoder = new TextDecoder();
    let entryOffset = centralDirectoryOffset;
    for (let index = 0; index < entryCount; index++) {
      if (entryOffset + 46 > bytes.length || view.getUint32(entryOffset, true) !== 0x02014b50) {
        throw new Error('The selected ZIP has a damaged directory.');
      }
      const method = view.getUint16(entryOffset + 10, true);
      const compressedSize = view.getUint32(entryOffset + 20, true);
      const filenameLength = view.getUint16(entryOffset + 28, true);
      const extraLength = view.getUint16(entryOffset + 30, true);
      const commentLength = view.getUint16(entryOffset + 32, true);
      const localOffset = view.getUint32(entryOffset + 42, true);
      const nameStart = entryOffset + 46;
      const filename = decoder.decode(bytes.subarray(nameStart, nameStart + filenameLength));

      if (filename === METADATA_FILENAME) {
        const values = zip64EntryValues(view, nameStart + filenameLength, extraLength, compressedSize, view.getUint32(entryOffset + 24, true), localOffset);
        if (method !== 0) {
          throw new Error('The ZIP identity metadata is compressed or unsupported. Use a ZIP created by this app.');
        }
        if (values.localOffset + 30 > bytes.length || view.getUint32(values.localOffset, true) !== 0x04034b50) {
          throw new Error('The ZIP identity metadata is damaged.');
        }
        const localNameLength = view.getUint16(values.localOffset + 26, true);
        const localExtraLength = view.getUint16(values.localOffset + 28, true);
        const dataStart = values.localOffset + 30 + localNameLength + localExtraLength;
        const dataEnd = dataStart + values.compressedSize;
        if (dataEnd > bytes.length) throw new Error('The ZIP identity metadata is incomplete.');
        const metadata = JSON.parse(decoder.decode(bytes.subarray(dataStart, dataEnd)));
        return validateMetadata(metadata, expectedChannelId);
      }

      entryOffset = nameStart + filenameLength + extraLength + commentLength;
    }

    throw new Error('This ZIP has no attachment-ID metadata. Select a ZIP created by this app; legacy ZIPs cannot be compared reliably.');
  }

  async function readMetadataFromFile(file, expectedChannelId) {
    const tailStart = Math.max(0, file.size - 22 - 65535);
    const tail = new Uint8Array(await file.slice(tailStart).arrayBuffer());
    const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    let eocdOffset = -1;
    for (let offset = tail.length - 22; offset >= 0; offset--) {
      if (tailView.getUint32(offset, true) === 0x06054b50 && offset + 22 + tailView.getUint16(offset + 20, true) === tail.length) {
        eocdOffset = offset;
        break;
      }
    }
    if (eocdOffset < 0) throw new Error('The selected file is not a readable ZIP archive.');

    let entryCount = tailView.getUint16(eocdOffset + 10, true);
    let directorySize = tailView.getUint32(eocdOffset + 12, true);
    let directoryOffset = tailView.getUint32(eocdOffset + 16, true);
    if (entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      const locatorOffset = eocdOffset - 20;
      if (locatorOffset < 0 || tailView.getUint32(locatorOffset, true) !== 0x07064b50) {
        throw new Error('This ZIP uses an unsupported archive layout.');
      }
      const zip64OffsetValue = tailView.getBigUint64(locatorOffset + 8, true);
      if (zip64OffsetValue > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('The ZIP is too large to compare in this browser.');
      const zip64Offset = Number(zip64OffsetValue);
      const zip64 = new DataView(await file.slice(zip64Offset, zip64Offset + 56).arrayBuffer());
      if (zip64.byteLength < 56 || zip64.getUint32(0, true) !== 0x06064b50) throw new Error('This ZIP uses an unsupported archive layout.');
      const entryCountValue = zip64.getBigUint64(32, true);
      const directorySizeValue = zip64.getBigUint64(40, true);
      const directoryOffsetValue = zip64.getBigUint64(48, true);
      if ([entryCountValue, directorySizeValue, directoryOffsetValue].some(value => value > BigInt(Number.MAX_SAFE_INTEGER))) {
        throw new Error('The ZIP is too large to compare in this browser.');
      }
      entryCount = Number(entryCountValue);
      directorySize = Number(directorySizeValue);
      directoryOffset = Number(directoryOffsetValue);
    }
    if (directoryOffset + directorySize > file.size) throw new Error('The selected ZIP has a damaged directory.');

    const directory = new Uint8Array(await file.slice(directoryOffset, directoryOffset + directorySize).arrayBuffer());
    const view = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
    const decoder = new TextDecoder();
    let entryOffset = 0;
    for (let index = 0; index < entryCount; index++) {
      if (entryOffset + 46 > directory.length || view.getUint32(entryOffset, true) !== 0x02014b50) {
        throw new Error('The selected ZIP has a damaged directory.');
      }
      const method = view.getUint16(entryOffset + 10, true);
      const compressedSize = view.getUint32(entryOffset + 20, true);
      const uncompressedSize = view.getUint32(entryOffset + 24, true);
      const filenameLength = view.getUint16(entryOffset + 28, true);
      const extraLength = view.getUint16(entryOffset + 30, true);
      const commentLength = view.getUint16(entryOffset + 32, true);
      const localOffset = view.getUint32(entryOffset + 42, true);
      const nameStart = entryOffset + 46;
      const extraStart = nameStart + filenameLength;
      const filename = decoder.decode(directory.subarray(nameStart, extraStart));

      if (filename === METADATA_FILENAME) {
        const values = zip64EntryValues(view, extraStart, extraLength, compressedSize, uncompressedSize, localOffset);
        if (method !== 0) throw new Error('The ZIP identity metadata is compressed or unsupported. Use a ZIP created by this app.');
        const local = new DataView(await file.slice(values.localOffset, values.localOffset + 30).arrayBuffer());
        if (local.byteLength < 30 || local.getUint32(0, true) !== 0x04034b50) throw new Error('The ZIP identity metadata is damaged.');
        const dataStart = values.localOffset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
        const data = await file.slice(dataStart, dataStart + values.compressedSize).arrayBuffer();
        if (data.byteLength !== values.compressedSize || values.compressedSize !== values.uncompressedSize) throw new Error('The ZIP identity metadata is incomplete.');
        return validateMetadata(JSON.parse(decoder.decode(data)), expectedChannelId);
      }

      entryOffset = nameStart + filenameLength + extraLength + commentLength;
    }
    throw new Error('This ZIP has no attachment-ID metadata. Select a ZIP created by this app; legacy ZIPs cannot be compared reliably.');
  }

  function getNewFiles(files, knownIds) {
    const known = knownIds instanceof Set ? knownIds : new Set(knownIds);
    return files.filter(file => !known.has(file.id));
  }

  const api = { readMetadata, readMetadataFromFile, getNewFiles };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ZipMetadata = api;
})(typeof window !== 'undefined' ? window : globalThis);