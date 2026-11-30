FROM inngest/inngest:v1.53.0@sha256:cae99a7f08bf0c5c4b94d311c51f8bb90c18ecf5d24595933243e97a22d35bb4
COPY --chmod=0555 infra/railway/inngest-start.sh /usr/local/bin/inngest-start.sh
CMD ["bash", "/usr/local/bin/inngest-start.sh"]
