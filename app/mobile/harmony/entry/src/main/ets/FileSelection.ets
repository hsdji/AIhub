import { common } from '@kit.AbilityKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { camera, cameraPicker } from '@kit.CameraKit';

export interface SelectedFile {
  name: string;
  uri: string;
  photo: boolean;
}

export async function selectFile(context: common.UIAbilityContext, source: string): Promise<SelectedFile | undefined> {
  let uri = '';
  if (source === 'camera') {
    const result = await cameraPicker.pick(context, [cameraPicker.PickerMediaType.PHOTO],
      { cameraPosition: camera.CameraPosition.CAMERA_POSITION_BACK });
    uri = result.resultUri;
  } else if (source === 'photo') {
    const options = new photoAccessHelper.PhotoSelectOptions();
    options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE;
    options.maxSelectNumber = 1;
    const result = await new photoAccessHelper.PhotoViewPicker().select(options);
    uri = result.photoUris[0] ?? '';
  } else {
    const options = new picker.DocumentSelectOptions();
    options.maxSelectNumber = 1;
    const result = await new picker.DocumentViewPicker(context).select(options);
    uri = result[0] ?? '';
  }
  if (!uri) {
    return undefined;
  }
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  try {
    return { name: file.name || (source === 'file' ? '附件' : '照片.jpg'), uri: uri, photo: source !== 'file' };
  } finally {
    await fileIo.close(file);
  }
}

export async function readSelectedFile(uri: string, maxBytes: number): Promise<ArrayBuffer> {
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const size = (await fileIo.stat(file.fd)).size;
    if (size === 0 || size > maxBytes) {
      throw new Error(size === 0 ? '文件为空' : '文件超过大小限制');
    }
    const buffer = new ArrayBuffer(size);
    let offset = 0;
    while (offset < size) {
      const chunk = new ArrayBuffer(Math.min(size - offset, 65536));
      const count = await fileIo.read(file.fd, chunk);
      if (count <= 0) {
        throw new Error('文件读取未完成，请重新选择');
      }
      new Uint8Array(buffer).set(new Uint8Array(chunk, 0, count), offset);
      offset += count;
    }
    return buffer;
  } finally {
    await fileIo.close(file);
  }
}
