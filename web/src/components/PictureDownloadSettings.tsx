// Settings: the file type pictures from the Assets tab download as. Kept in this browser.

import { SegmentedControl, Text, Title } from '@mantine/core';
import { PICTURE_FORMATS, setPictureFormat, usePictureFormat, type PictureFormat } from '../lib/pictureFormat';

export function PictureDownloadSettings() {
  const format = usePictureFormat();
  return (
    <>
      <Title order={2} size="h4" mt="xl" mb={4} id="picture-downloads">
        Picture downloads
      </Title>
      <Text size="sm" c="dimmed" mb="sm">
        The file type pictures download as, from Assets and Chat. The stored file doesn't change. GIFs, SVGs and moving pictures always
        download as uploaded. Kept in this browser.
      </Text>
      <SegmentedControl
        value={format}
        onChange={(v) => setPictureFormat(v as PictureFormat)}
        data={PICTURE_FORMATS.map(({ value, label }) => ({ value, label }))}
        aria-label="Download pictures as"
      />
      <Text size="xs" c="dimmed" mt={4}>
        {PICTURE_FORMATS.find((f) => f.value === format)!.detail}
      </Text>
    </>
  );
}
