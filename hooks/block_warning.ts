import type {ClientModule} from 'claude-code';

// Only the label changes color. Keep the recovery instructions steady.
const colors = ['#ff932f', '#ffad53', '#ffca83', '#ffdfa7', '#ffca83', '#ffad53', '#ff932f'];

const BlockWarning: ClientModule<null, number> = (_, surface) => {
  const reduced = 'isMotionReduced' in surface && surface.isMotionReduced;
  if (surface.state === undefined && !reduced) {
    let frame = 0;
    surface.setState(frame);
    const stop = surface.every(80, () => {
      surface.setState(++frame);
      if (frame === colors.length - 1) stop();
    });
  }
  return surface.elements.Text({
    bold: true, color: colors[reduced ? 0 : surface.state ?? 0], children: 'Savior blocked',
  });
};

export default BlockWarning;
