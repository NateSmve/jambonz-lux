# Jambonz All-in-One Mini for Railway
# Combines drachtio (SIP), Freeswitch (Media), and Feature Server (Application)

FROM drachtio/drachtio-server:v0.8.22 AS drachtio
FROM jambonz/freeswitch-modules:v0.7.0 AS freeswitch

FROM node:18-bullseye-slim

# Prevent interactive prompts
ENV DEBIAN_FRONTEND=noninteractive

# Install system dependencies
RUN apt-get update && apt-get install -y \
    supervisor \
    git \
    curl \
    sox \
    libssl1.1 \
    libcurl4 \
    libsqlite3-0 \
    libspeex1 \
    libspeexdsp1 \
    libedit2 \
    liblua5.2-0 \
    libopus0 \
    libpq5 \
    libshout3 \
    libmpg123-0 \
    libsndfile1 \
    libvorbis0a \
    libogg0 \
    libspandsp3 \
    libsndio7.0 \
    && rm -rf /var/lib/apt/lists/*

# Copy drachtio server binary and config
COPY --from=drachtio /usr/local/bin/drachtio /usr/local/bin/drachtio
COPY --from=drachtio /etc/drachtio /etc/drachtio

# Copy Freeswitch installation
COPY --from=freeswitch /usr/local/freeswitch /usr/local/freeswitch

# Install Jambonz Feature Server
WORKDIR /opt/jambonz-feature-server
RUN git clone --depth 1 --branch v0.8.8 https://github.com/jambonz/jambonz-feature-server.git . && \
    npm ci --only=production && \
    npm cache clean --force

# Create config directories
RUN mkdir -p /opt/jambonz-feature-server/config /etc/drachtio

# Copy configuration files
COPY jambonz-config.json /opt/jambonz-feature-server/config/local.json
COPY drachtio.conf.xml /etc/drachtio/drachtio.conf.xml
COPY supervisord.conf /etc/supervisor/conf.d/supervisord.conf

# Copy Freeswitch config modifications for WebRTC/Deepgram
COPY freeswitch/*.xml /usr/local/freeswitch/conf/

# Environment setup
ENV PATH="/usr/local/freeswitch/bin:/usr/local/bin:$PATH"
ENV NODE_ENV=production
ENV PORT=3000

# Expose SIP (UDP/TCP), Freeswitch ESL, and HTTP webhook listener
EXPOSE 5060/udp 5060/tcp 8021/tcp 3000/tcp

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=60s \
  CMD curl -f http://localhost:3000/health || exit 1

CMD ["/usr/bin/supervisord", "-c", "/etc/supervisor/conf.d/supervisord.conf"]
