;(() => {
  const subtleRoom = {
    duration: .2, tailStart: .025, decay: 35, amplitude: .018,
    levels: [.58, .44, -.32, .24, -.16],
  }
  const strongRoom = {
    duration: .36, tailStart: .018, decay: 20, amplitude: .031,
    levels: [.46, .35, -.27, .21, -.15],
    highpass: 560,
  }

  // Short, staggered reflections followed by a diffuse tail. Each stereo
  // channel keeps its own signal, with slightly different arrival times.
  function smallRoomImpulse(context, room) {
    const rate = context.sampleRate
    const impulse = context.createBuffer(2, Math.ceil(rate * room.duration), rate)
    const arrivals = [[11, 19, 28, 41, 53], [14, 17, 32, 37, 57]]
    const start = Math.round(rate * room.tailStart)
    const amplitude = room.amplitude * Math.sqrt(48000 / rate)
    // Use the same diffuse field on every launch to keep the room's tone stable.
    let seed = 1729
    for (let channel = 0; channel < 2; channel++) {
      const samples = impulse.getChannelData(channel)
      for (let i = start; i < samples.length; i++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
        const decay = Math.exp(-room.decay * (i - start) / rate)
        samples[i] = (seed / 0x80000000 - 1) * amplitude * decay
      }
      arrivals[channel].forEach((ms, index) => {
        samples[Math.round(rate * ms / 1000)] = room.levels[index]
      })
    }
    return impulse
  }

  function createReflections(context, preset, output) {
    const damping = context.createBiquadFilter()
    damping.type = 'lowpass'
    damping.frequency.value = 4800
    damping.Q.value = -3
    let input = damping
    if (preset.highpass) {
      input = context.createBiquadFilter()
      input.type = 'highpass'
      input.frequency.value = preset.highpass
      input.Q.value = -3
      input.connect(damping)
    }
    const room = context.createConvolver()
    room.normalize = false
    room.buffer = smallRoomImpulse(context, preset)
    const reflections = context.createGain()
    reflections.gain.value = 0
    damping.connect(room).connect(reflections).connect(output)
    return { input, gain: reflections.gain }
  }

  function createSpatialVolume(context) {
    const input = context.createBiquadFilter()
    input.type = 'highshelf'
    input.frequency.value = 3000
    input.gain.value = 0
    const direct = context.createGain()
    const output = context.createGain()
    input.connect(direct).connect(output)

    // Crossfade the two fixed impulses instead of rebuilding them during a drag.
    const subtle = createReflections(context, subtleRoom, output)
    const strong = createReflections(context, strongRoom, output)
    let lastSubtle = 0
    let lastStrong = 0
    let silent = false
    function update(enabled, volume, muted, strength = 1) {
      // Keep the top 20% dry. ReplayGain varies by song, so only the user's
      // slider position should determine the apparent distance.
      const level = enabled ? Math.min(1, volume / .8) : 1
      const amount = 1 - level
      const subtleMix = (1 - strength) * amount * amount * (3 - 2 * amount)
      const strongMix = strength * (1 - level ** 1.6)
      const now = context.currentTime
      function ramp(param, target) {
        param.cancelAndHoldAtTime(now)
        param.linearRampToValueAtTime(target, now + .045)
      }
      function blendRoom(room, previous, mix, gain) {
        if (previous === 0 && mix > 0) input.connect(room.input)
        if (previous > 0 && mix === 0) input.disconnect(room.input)
        ramp(room.gain, mix * gain)
      }
      if (subtleMix !== lastSubtle || strongMix !== lastStrong) {
        ramp(input.frequency, 3600 - 600 * strength)
        ramp(input.gain, -5 * subtleMix - 10.5 * strongMix)
        ramp(direct.gain, 1 - .14 * subtleMix - .34 * strongMix)
        blendRoom(subtle, lastSubtle, subtleMix, .32)
        blendRoom(strong, lastStrong, strongMix, .68)
        lastSubtle = subtleMix
        lastStrong = strongMix
      }
      // Gate after the room so muting cuts off even pending reflections.
      const shouldMute = muted || volume === 0
      if (silent !== shouldMute) {
        if (shouldMute) {
          output.gain.cancelScheduledValues(now)
          output.gain.setValueAtTime(0, now)
        } else {
          ramp(output.gain, 1)
        }
        silent = shouldMute
      }
    }
    return { input, output, update }
  }

  window.MenoRadioCore = Object.assign(window.MenoRadioCore || {}, { createSpatialVolume })
})()
