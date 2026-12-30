;(() => {
  // Sparse returns from distant surfaces. Different arrivals and diffuse
  // tails on each side keep the ambience wide even for a mono source.
  function openSpaceImpulse(context) {
    const rate = context.sampleRate
    const impulse = context.createBuffer(2, Math.ceil(rate * .72), rate)
    const arrivals = [[24, 43, 56, 81], [29, 38, 63, 74]]
    const levels = [.26, -.19, .13, .08]
    const start = Math.round(rate * .038)
    const amplitude = .012 * Math.sqrt(48000 / rate)
    let seed = 1729
    for (let channel = 0; channel < 2; channel++) {
      const samples = impulse.getChannelData(channel)
      for (let i = start; i < samples.length; i++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
        const time = (i - start) / rate
        const envelope = Math.min(1, time / .02) * Math.exp(-9.5 * time)
        samples[i] = (seed / 0x80000000 - 1) * amplitude * envelope
      }
      arrivals[channel].forEach((ms, index) => {
        samples[Math.round(rate * ms / 1000)] += levels[index]
      })
    }
    return impulse
  }

  function createReflections(context, output) {
    const input = context.createBiquadFilter()
    input.type = 'highpass'
    input.frequency.value = 190
    input.Q.value = -3
    const damping = context.createBiquadFilter()
    damping.type = 'lowpass'
    damping.frequency.value = Math.min(10000, context.sampleRate / 2)
    damping.Q.value = -3
    const space = context.createConvolver()
    space.normalize = false
    space.buffer = openSpaceImpulse(context)
    const reflections = context.createGain()
    reflections.gain.value = 0
    input.connect(damping).connect(space).connect(reflections).connect(output)
    return { input, gain: reflections.gain }
  }

  // Two early returns from the front sides, ahead of the diffuse field.
  // Keep the direct path unfiltered by the HRTF to preserve vocal clarity.
  function createBinauralSend(context, source, output) {
    const send = context.createGain()
    send.gain.value = 0
    // Upmix mono before splitting so both virtual sources receive it.
    send.channelCountMode = 'explicit'
    send.channelCount = 2
    const highpass = context.createBiquadFilter()
    highpass.type = 'highpass'
    highpass.frequency.value = 250
    highpass.Q.value = -3
    const channels = context.createChannelSplitter(2)
    send.connect(highpass).connect(channels)
    for (const side of [0, 1]) {
      const delay = context.createDelay(.02)
      delay.delayTime.value = side === 0 ? .005 : .011
      const panner = context.createPanner()
      panner.panningModel = 'HRTF'
      panner.rolloffFactor = 0
      panner.positionX.value = side === 0 ? -1.73 : 1.73
      panner.positionZ.value = -1
      channels.connect(delay, side)
      delay.connect(panner).connect(output)
    }
    source.connect(send)
    return send.gain
  }

  function createSpatialVolume(context) {
    // Blend in (L + R) / 2 to narrow the source without changing its center.
    // The stereo reflections are generated after this blend.
    const input = context.createGain()
    const stereo = context.createGain()
    const mono = context.createGain()
    mono.channelCountMode = 'explicit'
    mono.channelCount = 1
    mono.gain.value = 0
    const source = context.createGain()
    input.connect(stereo).connect(source)
    input.connect(mono).connect(source)

    const lowMid = context.createBiquadFilter()
    lowMid.type = 'peaking'
    lowMid.frequency.value = 320
    lowMid.Q.value = .8
    const air = context.createBiquadFilter()
    air.type = 'highshelf'
    air.frequency.value = Math.min(8000, context.sampleRate / 2)
    const direct = context.createGain()
    const output = context.createGain()
    source.connect(lowMid).connect(air).connect(direct).connect(output)

    const reflections = createReflections(context, output)
    let binauralSend
    let lastBinaural = 0
    let lastDistance = 0
    let silent = false
    function update(enabled, volume, muted, strength = 1, hrtf = false) {
      // Keep the top 20% dry. ReplayGain varies by song, so only the user's
      // slider position should determine the apparent distance.
      const amount = enabled ? 1 - Math.min(1, volume / .8) : 0
      const distance = amount * amount * (3 - 2 * amount) * (.23 + .77 * strength)
      const binaural = hrtf ? distance : 0
      const now = context.currentTime
      function ramp(param, target) {
        param.cancelAndHoldAtTime(now)
        param.linearRampToValueAtTime(target, now + .045)
      }
      if (binaural !== lastBinaural || distance !== lastDistance) {
        if (binaural > 0 && !binauralSend) binauralSend = createBinauralSend(context, source, output)
        // Chromium's HRTF response gets louder at higher sample rates.
        const sendLevel = .34 * 48000 / Math.max(32000, context.sampleRate)
        if (binauralSend) ramp(binauralSend, sendLevel * binaural)
        // Offset some of the extra reflected energy when comparing modes.
        ramp(direct.gain, 1 - .4 * distance - .15 * binaural ** 2)
        lastBinaural = binaural
      }
      if (distance !== lastDistance) {
        if (lastDistance === 0) source.connect(reflections.input)
        if (distance === 0) source.disconnect(reflections.input)
        ramp(stereo.gain, 1 - .84 * distance)
        ramp(mono.gain, .84 * distance)
        ramp(lowMid.gain, -1.8 * distance)
        ramp(air.gain, -2 * distance)
        ramp(reflections.gain, .94 * distance)
        lastDistance = distance
      }
      // Gate after the mix so muting cuts off even pending reflections.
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
